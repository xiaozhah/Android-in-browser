// The disks of the player. While a phone is being made ("bake") a disk lives in memory and starts empty or from a
// template. In the finished phone it is a pack: its chunks in the order they are read, cut into compressed pieces that are
// fetched when Android first reads them. What Android writes stays on top, in memory or on this device (slots.ts).
import { CowDisk, SparseBase, ZeroBase, type DiskBase, type DiskSnapshotState } from "../../js/core/block.ts";
import { bundledBoot } from "../../js/core/kernel.ts";
import { readKwsparse } from "../../js/core/kwsparse.ts";
import type { DeviceContext } from "../../js/core/devices.ts";
import { idOf, LocalPieces } from "./local.ts";
import { SlotStore } from "./slots.ts";
import { unpacked } from "./unpack.ts";

/** Which chunks of a disk a pack has: piece p, one file, is the chunks ids[p * per] and on, `per` of them. */
export interface PackIndex {
	name: string;
	/** The disk's size in bytes. A chunk that is not in the pack reads as zeros. */
	size: number;
	/** Base64 of a little-endian u32 array. */
	ids: string;
	per: number;
	/** A chunk's bytes. */
	chunk: number;
	/** How many pieces a start reads: the first ones, fetched ahead. */
	ahead?: number;
	/** How many the first use reads: fetched into the browser's cache after the start. */
	soon?: number;
	/** How many are in the order they are read, so that the next ones follow a read one. */
	used?: number;
}

export type BakeSpec = { kind: "bake"; name: string; size: number; /** "bundled", or the address of a kwsparse image. */ template?: string };
/** The pieces are the files url/0, url/1, ... With `keep`, what is written is kept on this device; `gen` is the save to go on from. */
export type PackSpec = { kind: "pack"; url: string; index: PackIndex; keep?: boolean; gen?: number };
/** The published system image, read as url/FROM-TO in the order of `index`, and the pack of what a start reads of it. */
export type ImageSpec = { kind: "image"; url: string; index: PackIndex; warm?: PackSpec };

const u32 = (b64: string) => new Uint32Array(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);

/** What a trace counts in. */
const PAGE = 4096;

/** What the page can ask the kernel's worker about its packs. */
const packs: PackBase[] = [];
/** Pieces kept of each pack for the reads that follow: the least recently read go first. */
const KEPT = 32 << 20;
/** Pieces fetched ahead that nobody has read: more than these stay in the browser's cache only. */
const UNREAD = 32;
/** A read that has to wait fetches this many of the following pieces too. */
const NEXT = 6;
/** The same with a store on this device, where the pieces of the first use come anyway. */
const NEXT_LOCAL = 1;
/** Reads of all packs that wait for the network now: what might be read later gives way to them. */
let urgent = 0;
if (typeof BroadcastChannel === "function" && typeof document === "undefined") {
	const ch = new BroadcastChannel("kw-pack");
	ch.onmessage = (e) => {
		if (e.data?.t === "ask" && packs.length) ch.postMessage({ t: "answer", id: e.data.id, packs: packs.map((p) => e.data.brief ? { ...p.report(), trace: [] } : p.report()) });
	};
}

export class PackBase implements DiskBase {
	readonly size: number;
	readonly identity: string;
	readonly #name: string;
	readonly #file: (p: number) => string;
	readonly #per: number;
	readonly #chunk: number;
	readonly #soon: number;
	readonly #ahead: number;
	readonly #used: number;
	readonly #under: PackBase | undefined;
	#local: LocalPieces | undefined;
	/** chunk to its place in the pack. */
	readonly #place = new Map<number, number>();
	/** Pieces being fetched, or fetched ahead and not read yet. */
	readonly #coming = new Map<number, Promise<Uint8Array>>();
	/** Those of them that only might be read, the oldest first. */
	readonly #guessed = new Set<number>();
	/** Pieces that were read, the least recent first. */
	readonly #kept = new Map<number, Uint8Array>();
	readonly #log: (m: string) => void;
	readonly #t0 = performance.now();
	readonly #seen = new Set<number>();
	readonly trace: Array<[number, number]> = [];
	stats = { requests: 0, bytes: 0, misses: 0, missMs: 0, local: 0 };

	/** `under` has what this pack has not. */
	constructor(index: PackIndex, file: (p: number) => string, log: (m: string) => void, under?: PackBase, local?: LocalPieces) {
		this.#name = index.name;
		this.#file = file;
		this.#log = log;
		this.#per = index.per;
		this.#chunk = index.chunk;
		this.#soon = index.soon ?? 0;
		this.#used = index.used ?? 0;
		this.#under = under;
		this.#local = local;
		this.size = index.size;
		this.identity = `pack ${index.name}`;
		u32(index.ids).forEach((c, i) => this.#place.set(c, i));
		this.#ahead = index.ahead ?? 0;
		packs.push(this);
		void this.#fetchAhead();
	}

	report() {
		return { name: this.#name, ...this.stats, coming: this.#coming.size, kept: this.#kept.size, trace: this.trace };
	}

	async #get(p: number, priority: RequestPriority = "high"): Promise<Uint8Array> {
		for (let tries = 0; ; tries++) {
			try {
				this.stats.requests++;
				const r = await fetch(this.#file(p), { priority });
				if (!r.ok) throw new Error(`HTTP ${r.status}`);
				const b = await unpacked(r);
				this.stats.bytes += b.length;
				if (this.#local && !this.#local.put(p, b)) {
					this.#log(`[host] ${this.#name}: no more room on this device`);
					this.#local = undefined;
				}
				return b;
			} catch (e) {
				if (tries >= 6) throw e;
				this.#log(`[host] ${this.#name}: ${(e as Error).message}, trying again`);
				await new Promise((done) => setTimeout(done, 300 * 2 ** tries));
			}
		}
	}

	#piece(p: number): Promise<Uint8Array> {
		let r = this.#coming.get(p);
		if (!r) {
			r = this.#get(p);
			r.catch(() => this.#coming.delete(p));
			this.#coming.set(p, r);
		}
		return r;
	}

	/** Fetches what a start reads before Android asks, eight pieces at a time; then, four at a time and after all else, what the first use reads. */
	async #fetchAhead(): Promise<void> {
		const rest = Array(this.#ahead).keys();
		const run = async () => {
			for (const p of rest) if (!this.#has(p)) await this.#piece(p).then((b) => this.#local && this.#keep(p, b)).catch(() => {});
		};
		await Promise.all(Array.from({ length: 8 }, run));
		await new Promise((done) => setTimeout(done, 500));
		const later = Array.from({ length: Math.max(0, this.#soon - this.#ahead) }, (_, i) => this.#ahead + i).values();
		const cache = async () => {
			for (const p of later) {
				for (let i = 0; urgent && i < 25; i++) await new Promise((done) => setTimeout(done, 20));
				if (this.#has(p) || this.#coming.has(p)) continue;
				if (this.#local) await this.#get(p, "low").catch(() => {});
				else await fetch(this.#file(p), { priority: "low" }).then((r) => r.arrayBuffer()).catch(() => {});
			}
		};
		await Promise.all([cache(), cache(), cache(), cache()]);
	}

	#has(p: number): boolean {
		return this.#kept.has(p) || !!this.#local?.has(p);
	}

	/** Fetches a piece that will probably be read, and gives up the one that has waited longest. */
	#guess(p: number): void {
		if (this.#has(p) || this.#coming.has(p)) return;
		this.#piece(p).catch(() => {});
		this.#guessed.add(p);
		if (this.#guessed.size <= UNREAD) return;
		const old = this.#guessed.values().next().value!;
		this.#guessed.delete(old);
		// One still on its way may have a reader, who has its promise.
		this.#coming.delete(old);
	}

	#keep(p: number, b: Uint8Array): void {
		this.#guessed.delete(p);
		this.#coming.delete(p);
		this.#kept.delete(p);
		if (this.#local?.has(p)) return;
		this.#kept.set(p, b);
		if (this.#kept.size * this.#per * this.#chunk > KEPT) this.#kept.delete(this.#kept.keys().next().value!);
	}

	/** Copies `n` bytes at `inner` of chunk `c` to out[to]; a promise if they must be fetched. */
	#copy(c: number, inner: number, n: number, out: Uint8Array, to: number): Promise<void> | undefined {
		const i = this.#place.get(c);
		if (i === undefined) return this.#under?.#read(c * this.#chunk + inner, n, out, to);
		const p = Math.floor(i / this.#per), from = (i % this.#per) * this.#chunk + inner;
		const got = (b: Uint8Array) => {
			this.#keep(p, b);
			out.set(b.subarray(from, from + n), to);
		};
		if (this.#local?.read(p, from, out.subarray(to, to + n))) return void this.stats.local++;
		const kept = this.#kept.get(p);
		if (kept) return void got(kept);
		const t = performance.now();
		for (let k = p + 1; k <= p + (this.#local ? NEXT_LOCAL : NEXT) && k < this.#used; k++) this.#guess(k);
		urgent++;
		return this.#piece(p).finally(() => urgent--).then((b) => {
			got(b);
			this.stats.misses++;
			this.stats.missMs += performance.now() - t;
		});
	}

	/** One page, if it is on this device. */
	readNow(off: number, out: Uint8Array): boolean {
		const c = Math.floor(off / this.#chunk), inner = off - c * this.#chunk, i = this.#place.get(c);
		if (inner + out.length > this.#chunk) return false;
		if (i === undefined) {
			if (!this.#under) return out.fill(0), true;
			if (!this.#under.readNow(off, out)) return false;
		} else if (!this.#local?.read(Math.floor(i / this.#per), (i % this.#per) * this.#chunk + inner, out)) return false;
		else this.stats.local++;
		this.#note(Math.floor(off / PAGE));
		return true;
	}

	#note(c: number): void {
		if (this.#seen.has(c)) return;
		this.#seen.add(c);
		this.trace.push([Math.round(performance.now() - this.#t0), c]);
	}

	read(off: number, len: number): Uint8Array | Promise<Uint8Array> {
		for (let c = Math.floor(off / PAGE); c * PAGE < off + len; c++) this.#note(c);
		const out = new Uint8Array(len), wait = this.#read(off, len, out, 0);
		return wait ? wait.then(() => out) : out;
	}

	#read(off: number, len: number, out: Uint8Array, to: number): Promise<void> | undefined {
		const waits: Promise<void>[] = [];
		for (let at = off; at < off + len;) {
			const c = Math.floor(at / this.#chunk), inner = at - c * this.#chunk, n = Math.min(this.#chunk - inner, off + len - at);
			const wait = this.#copy(c, inner, n, out, to + at - off);
			if (wait) waits.push(wait);
			at += n;
		}
		return waits.length ? Promise.all(waits).then(() => {}) : undefined;
	}
}

/** A disk a snapshot can name: a pack is made from the very content the snapshot saw, and slots are kept as it saw them. */
class NamedDisk extends CowDisk {
	named = "";
	slots?: SlotStore;
	override snapshotState(): DiskSnapshotState {
		return { name: this.named, identity: `player ${this.named}`, gen: this.slots?.gen ?? 0 };
	}
	override snapshotSeal(): { state: DiskSnapshotState; done: Promise<void> } {
		const { slots } = this;
		if (!slots) return { state: this.snapshotState(), done: Promise.resolve() };
		const { done } = super.snapshotSeal();
		slots.gen++;
		return { state: this.snapshotState(), done: done.then(() => slots.seal()) };
	}
	/** A swap disk is never flushed: what waits in memory goes to the device all the same. */
	override write(off: number, views: Uint8Array[]): unknown {
		const r = super.write(off, views);
		return this.slots && this.dirty.size > 1024 ? Promise.resolve(r).then(() => this.flush()) : r;
	}
}

export async function bakeDisk(spec: BakeSpec, ctx: DeviceContext): Promise<CowDisk> {
	let base: DiskBase = new ZeroBase(spec.size);
	if (spec.template) {
		const image = await readKwsparse(spec.template === "bundled" ? bundledBoot(ctx.module).datadisk! : await (await fetch(spec.template)).arrayBuffer());
		base = SparseBase.fromKwsparse(image);
	}
	return named(base, spec.name, ctx);
}

const named = (base: DiskBase, name: string, ctx: DeviceContext, slots?: SlotStore) => {
	const d = new NamedDisk(base, { log: ctx.log, store: slots });
	d.named = name;
	d.slots = slots;
	return slots ? d.open() : d;
};

const localOf = async (url: string, index: PackIndex, name = index.name) =>
	LocalPieces.open(name, await idOf(`${url} ${index.per} ${index.ids}`), Math.ceil(u32(index.ids).length / index.per), index.per * index.chunk);

export async function packDisk({ url, index, keep, gen }: PackSpec, ctx: DeviceContext): Promise<CowDisk> {
	return named(new PackBase(index, (p) => `${url}/${p}`, ctx.log, undefined, await localOf(url, index)), index.name, ctx, await (keep ? SlotStore.load(index.name, gen) : SlotStore.scratch(index.name)));
}

export async function imageDisk({ url, index, warm }: ImageSpec, ctx: DeviceContext): Promise<CowDisk> {
	const step = index.per * index.chunk;
	const all = new PackBase(index, (p) => `${url}/${p * step}-${Math.min(index.size, (p + 1) * step)}`, ctx.log, undefined, await localOf(url, index, "system"));
	return named(warm ? new PackBase(warm.index, (p) => `${warm.url}/${p}`, ctx.log, all, await localOf(warm.url, warm.index)) : all, index.name, ctx);
}
