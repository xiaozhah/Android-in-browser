// What Android wrote to a disk, in one file of 4 KiB slots in the browser's own file system (kernel worker only: it
// needs synchronous file handles). A saved machine must find its disks exactly as they were, while the running one
// writes on: a slot of the last save is therefore never overwritten, a new version of its block goes to another slot.
import type { OverlayStore, StoreIndex } from "../../js/core/block.ts";

const BLOCK = 4096, ZERO = 0xffffffff;
/** Files are read into this first: the machine's memory is shared, which not every browser reads into. */
export const PAGE = new Uint8Array(BLOCK);

interface File {
	read(b: Uint8Array, o: { at: number }): number;
	write(b: Uint8Array, o: { at: number }): number;
	truncate(n: number): void;
	getSize(): number;
	flush(): void;
	close(): void;
}

/** Opens a file for this worker; the page before may still be closing it. */
export async function openSync(dir: FileSystemDirectoryHandle, name: string, tries = 50): Promise<File> {
	const f = await dir.getFileHandle(name, { create: true }) as FileSystemFileHandle & { createSyncAccessHandle(): Promise<File> };
	for (let i = 0; ; i++) {
		try {
			return await f.createSyncAccessHandle();
		} catch (e) {
			if (i >= tries) throw e;
			await new Promise((r) => setTimeout(r, 100));
		}
	}
}

export const savedDir = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("phone", { create: true });

export class SlotStore implements OverlayStore {
	readonly name: string;
	/** The save this content belongs to (snapshotState's generation). */
	gen: number;
	readonly #dir: FileSystemDirectoryHandle;
	readonly #file: File;
	/** Block to slot, or ZERO. */
	readonly #at = new Map<number, number>();
	/** The slots of saves, by generation: not to be overwritten. */
	readonly #saves = new Map<number, Uint32Array>();
	/** One byte a slot: 1 if a save has it. */
	#pinned = new Uint8Array(1 << 14);
	#free: number[] = [];
	#end = 0;

	private constructor(name: string, dir: FileSystemDirectoryHandle, file: File, gen: number) {
		this.name = name;
		this.#dir = dir;
		this.#file = file;
		this.gen = gen;
	}

	/** An empty disk for this page only: what Android writes, its swap above all, is not to fill the page's memory. */
	static async scratch(name: string): Promise<SlotStore | undefined> {
		try {
			const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("scratch", { create: true });
			const s = new SlotStore(name, dir, await openSync(dir, name, 15), 0);
			s.#file.truncate(0);
			return s;
		} catch {
			return undefined;
		}
	}

	/** The disk as save `gen` left it; without one, empty. */
	static async load(name: string, gen?: number): Promise<SlotStore> {
		const dir = await savedDir(), s = new SlotStore(name, dir, await openSync(dir, name), gen ?? 0);
		if (gen === undefined) s.#file.truncate(0);
		else {
			const map = new Uint32Array(await (await (await dir.getFileHandle(`${name}.${gen}`)).getFile()).arrayBuffer());
			for (let i = 0; i < map.length; i += 2) s.#at.set(map[i]!, map[i + 1]!);
			s.#saves.set(gen, map);
			s.#end = Math.ceil(s.#file.getSize() / BLOCK);
			s.#sweep();
		}
		const ch = new BroadcastChannel("kw-saved");
		ch.onmessage = (e) => void s.#keep(e.data[name]);
		return s;
	}

	async open(): Promise<StoreIndex> {
		return { keys: new Set(this.#at.keys()), initialized: true };
	}

	readNow(b: number, out: Uint8Array): boolean {
		const slot = this.#at.get(b);
		if (slot === undefined) return false;
		if (slot === ZERO) out.fill(0);
		else {
			if (this.#file.read(PAGE, { at: slot * BLOCK }) !== BLOCK) throw new Error(`${this.name}: slot ${slot} is missing`);
			out.set(PAGE);
		}
		return true;
	}

	async getBlocks(blocks: number[]): Promise<Map<number, Uint8Array>> {
		const out = new Map<number, Uint8Array>();
		const list = blocks.filter((b) => this.#at.has(b)).map((b) => [b, this.#at.get(b)!] as const).sort((a, b) => a[1] - b[1]);
		for (let i = 0, k; i < list.length; i = k) {
			const slot = list[i]![1];
			for (k = i + 1; k < list.length && slot !== ZERO && list[k]![1] === slot + k - i;) k++;
			if (slot === ZERO) {
				out.set(list[i]![0], new Uint8Array(0));
				continue;
			}
			const buf = new Uint8Array((k - i) * BLOCK);
			if (this.#file.read(buf, { at: slot * BLOCK }) !== buf.length) throw new Error(`${this.name}: slot ${slot} is missing`);
			for (let j = i; j < k; j++) out.set(list[j]![0], buf.subarray((j - i) * BLOCK, (j - i + 1) * BLOCK));
		}
		return out;
	}

	async save(puts: Array<[number, Uint8Array]>, dels: number[]): Promise<void> {
		let run: Uint8Array[] = [], start = 0;
		const write = () => {
			if (!run.length) return;
			const buf = new Uint8Array(run.length * BLOCK);
			run.forEach((v, i) => buf.set(v, i * BLOCK));
			if (this.#file.write(buf, { at: start * BLOCK }) !== buf.length) throw new Error(`${this.name}: the storage is full`);
			run = [];
		};
		for (const [b, v] of puts) {
			const old = this.#at.get(b);
			let slot = ZERO;
			if (v.length) {
				slot = old !== undefined && old !== ZERO && !this.#pinned[old] ? old : this.#free.pop() ?? this.#end++;
				if (run.length && slot !== start + run.length) write();
				if (!run.length) start = slot;
				run.push(v);
			}
			if (old !== undefined && old !== slot) this.#release(old);
			this.#at.set(b, slot);
		}
		write();
		for (const b of dels) {
			this.#release(this.#at.get(b) ?? ZERO);
			this.#at.delete(b);
		}
	}

	#release(slot: number): void {
		if (slot !== ZERO && !this.#pinned[slot]) this.#free.push(slot);
	}

	/** At a machine's consistent point: writes down where every block is, as save `gen`. */
	async seal(): Promise<void> {
		this.#file.flush();
		const map = new Uint32Array(this.#at.size * 2);
		let i = 0;
		for (const [b, s] of this.#at) {
			map[i++] = b;
			map[i++] = s;
		}
		this.#saves.set(this.gen, map);
		this.#sweep();
		const f = await openSync(this.#dir, `${this.name}.${this.gen}`);
		f.truncate(0);
		f.write(new Uint8Array(map.buffer), { at: 0 });
		f.flush();
		f.close();
	}

	/** Save `gen` is complete: the others, before it or given up, are not needed any more. */
	async #keep(gen: number): Promise<void> {
		if (!this.#saves.has(gen)) return;
		for (const g of [...this.#saves.keys()]) if (g !== gen) {
			this.#saves.delete(g);
			await this.#dir.removeEntry(`${this.name}.${g}`).catch(() => {});
		}
		this.#sweep();
	}

	#sweep(): void {
		this.#pinned = new Uint8Array(Math.max(1 << 14, this.#end * 2));
		for (const map of this.#saves.values()) for (let i = 1; i < map.length; i += 2) if (map[i] !== ZERO) this.#pinned[map[i]!] = 1;
		const used = this.#pinned.slice();
		for (const s of this.#at.values()) if (s !== ZERO) used[s] = 1;
		this.#free = [];
		for (let s = this.#end - 1; s >= 0; s--) if (!used[s]) this.#free.push(s);
	}

	async clear(): Promise<void> { throw new Error("not used"); }
}
