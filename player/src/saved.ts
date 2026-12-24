// The phone on this device: what Android wrote (slots.ts) and, now and then, the whole machine, so that the next start
// goes on where this one was, without a download. Two machine files take turns; the older one stays until the newer is
// complete.
import { report } from "./report.ts";
import { CHUNK, encodeFileParts, type KernelSnapshot } from "../../js/core/snapshot.ts";
import type { WorkerKernel } from "../../js/core/worker-host.ts";
import { RING, ROOM, type SaveJob, type SaveMessage } from "./save-worker.ts";

export interface Saved {
	seq: number;
	/** The published phone it began as: what was not changed still comes from there. */
	phone: string;
	/** The disks' generations by name. */
	disks: Record<string, number>;
	at: number;
	/** The bytes of the graphics state, which the file has first, and of the snapshot's start, which it has after that. Not in older files, which have a snapshot as it is. */
	graphics?: number;
	prefix?: number;
}
const FILES = ["machine.a", "machine.b"];
const dirOf = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("phone", { create: true });

/** Whether this page may keep the phone here: one page at a time, and not in a private window. */
export function claim(): Promise<boolean> {
	return new Promise((done) => {
		if (!navigator.storage?.getDirectory || !navigator.locks) return done(false);
		// A page that reloads is given up a little later.
		void navigator.locks.request("phone", { signal: AbortSignal.timeout(3000) }, async () => {
			const ok = await dirOf().then(() => true, () => false);
			done(ok);
			if (ok) await new Promise(() => {});
		}).catch(() => done(false));
	});
}

/** The last complete save, if any. */
export async function find(): Promise<{ saved: Saved; file: File } | undefined> {
	const dir = await dirOf();
	let best: { saved: Saved; file: File } | undefined;
	for (const name of FILES) {
		try {
			const file = await (await dir.getFileHandle(name)).getFile();
			const saved = JSON.parse((await file.slice(0, 4096).text()).replace(/\0+$/, "")) as Saved;
			if (saved.seq > (best?.saved.seq ?? 0)) best = { saved, file };
		} catch { /* none, or not complete */ }
	}
	return best;
}

/** The file's snapshot, 4 MiB at a time. */
export function read(file: File, { graphics = 0, prefix = 0 }: Saved): ReadableStream<Uint8Array> {
	const start = 4096 + Math.ceil(graphics / 4096) * 4096;
	const parts: Array<[number, number]> = [[start, start + prefix], [4096, 4096 + graphics], [start + prefix, file.size]];
	return new ReadableStream({
		async pull(c) {
			while (parts[0] && parts[0][0] >= parts[0][1]) parts.shift();
			const p = parts[0];
			if (!p) return c.close();
			const b = new Uint8Array(await file.slice(p[0], Math.min(p[0] + (4 << 20), p[1])).arrayBuffer());
			p[0] += b.length;
			c.enqueue(b);
		},
	}, { highWaterMark: 1 });
}

export async function forget(): Promise<void> {
	await (await navigator.storage.getDirectory()).removeEntry("phone", { recursive: true });
}

/** Saves the machine again and again while the page lives. */
export class Saver {
	readonly #vm: WorkerKernel;
	readonly #phone: string;
	readonly #worker = new Worker(new URL("./save-worker.ts", import.meta.url), { type: "module", name: "save" });
	readonly #channel = new BroadcastChannel("kw-saved");
	#seq: number;
	#busy: Promise<void> | undefined;
	/** The time of the last touch, and of the last save. */
	used = performance.now();
	last = 0;
	/** For a developer: how long Android stood still, in ms, and how large the file is. */
	log: Array<{ ms: number; still: number; bytes: number } | { error: string }> = [];

	constructor(vm: WorkerKernel, phone: string, seq: number) {
		this.#vm = vm;
		this.#phone = phone;
		this.#seq = seq;
		void navigator.storage.persist?.();
		document.addEventListener("visibilitychange", () => { if (document.hidden && this.used > this.last) void this.save(); });
		// While nobody touches it, Android can stand still for a moment.
		setInterval(() => {
			const now = performance.now();
			if (!document.hidden && this.used > this.last && now - this.used > 8000 && now - this.last > 60000) void this.save();
		}, 2000);
	}

	/** When no save is under way any more. */
	async settled(): Promise<void> {
		await this.#busy;
	}

	save(): Promise<void> {
		return this.#busy ??= this.#save().catch((e) => { this.log.push({ error: String(e) }); report("not saved", String(e)); }).finally(() => (this.#busy = undefined));
	}

	async #save(): Promise<void> {
		const t0 = performance.now(), seq = this.#seq + 1, file = FILES[seq % 2]!;
		let still = 0, bytes = 0;
		report("save");
		// Written as it is read back, never held: an iPhone ends a page that needs another hundred megabytes, even for a
		// moment, and what the graphics module once used it never gives back.
		const ring = new SharedArrayBuffer(RING.bytes + RING.slots * RING.slot), gpu = this.#vm.gl!.gpu!;
		gpu.savedBytes = 0;
		await this.#ask({ open: file, ring });
		const end = sinkTo(ring, gpu);
		let done = false;
		try {
			await this.#vm.snapshot({
				inPlace: true, dropCaches: false, commitTimeoutMs: 60000,
				commit: async (s) => {
					still = performance.now();
					end();
					report("saving", { memory: s.memory.byteLength, graphics: gpu.savedBytes });
					const disks = Object.fromEntries(s.disks.map((d) => [d.name, d.gen]));
					bytes = await this.#write(s, gpu.savedBytes, FILES[(seq + 1) % 2]!, { seq, phone: this.#phone, disks, at: Date.now() });
					done = true;
					this.#seq = seq;
					this.#channel.postMessage(disks);
				},
				hold: () => "continue",
			});
		} finally {
			end();
			if (!done) await this.#ask({ close: true }).catch(() => {});
		}
		this.last = performance.now();
		this.log.push({ ms: Math.round(this.last - t0), still: Math.round(this.last - still), bytes });
		report("saved", this.log.at(-1));
	}

	#ask(m: SaveMessage, give: Transferable[] = []): Promise<number> {
		return new Promise((done, fail) => {
			this.#worker.onmessage = (e: MessageEvent<{ bytes: number } | { error: string }>) => "error" in e.data ? fail(new Error(e.data.error)) : done(e.data.bytes);
			this.#worker.onerror = (e) => fail(new Error(e.message));
			this.#worker.postMessage(m, give);
		});
	}

	#write(s: KernelSnapshot, graphics: number, other: string, saved: Saved): Promise<number> {
		const free = s.freePages!, n = s.memory.byteLength / CHUNK, chunks: number[] = [];
		// A chunk is 16 pages, two bytes of the map.
		for (let c = 0; c < n; c++) if (free[c * 2] !== 255 || free[c * 2 + 1] !== 255) chunks.push(c);
		// Of the graphics state only the length is asked for.
		const { prefix } = encodeFileParts({ ...s, gpu: { length: graphics } as Uint8Array }, chunks.length);
		const job: SaveJob = { other, label: JSON.stringify({ ...saved, graphics, prefix: prefix.length }), prefix, graphics, memory: s.memory, free, chunks: Uint32Array.from(chunks) };
		return this.#ask({ job });
	}
}

/** Sends what the renderer saves through the ring, in parts, and gives what ends it. */
function sinkTo(ring: SharedArrayBuffer, gpu: { saveSink?: (b: Uint8Array, at: number) => boolean }): () => void {
	const c = new Int32Array(ring, 0, RING.bytes / 4), to = new Uint8Array(ring, RING.bytes);
	let head = 0, ended = false;
	const put = (at: number, b: Uint8Array | null): boolean => {
		// This thread may not sleep. The worker needs a few milliseconds for a part.
		for (const t0 = performance.now(); head - Atomics.load(c, RING.TAIL) >= RING.slots;) if (performance.now() - t0 > 3000) return false;
		const k = head % RING.slots;
		if (b) to.set(b, k * RING.slot);
		c[RING.INFO + k * 2] = at;
		c[RING.INFO + k * 2 + 1] = b ? b.length : -1;
		Atomics.store(c, RING.HEAD, ++head);
		Atomics.notify(c, RING.HEAD);
		return !Atomics.load(c, RING.FAILED);
	};
	gpu.saveSink = (b, at) => {
		if (at + b.length > ROOM) return false;
		for (let i = 0; i < b.length; i += RING.slot) if (!put(at + i, b.subarray(i, i + RING.slot))) return false;
		return true;
	};
	return () => {
		if (ended) return;
		ended = true;
		gpu.saveSink = undefined;
		// The worker takes its next message after this.
		put(0, null);
	};
}
