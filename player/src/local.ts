// What was downloaded, on this device. A pack's pieces are unpacked once into one file of the browser's own file system,
// and read from there four kilobytes at a time without waiting (kernel worker only: it needs synchronous file handles);
// the machine's pieces are kept as they came.
import { openSync, PAGE } from "./slots.ts";

type File = Awaited<ReturnType<typeof openSync>>;

const DIR = "pieces";

export class LocalPieces {
	readonly #file: File;
	readonly #map: File;
	readonly #have: Uint8Array;
	readonly #size: number;
	#timer = 0;

	private constructor(file: File, map: File, count: number, size: number) {
		this.#file = file;
		this.#map = map;
		this.#size = size;
		this.#have = new Uint8Array(count);
		if (map.getSize() === count) map.read(this.#have, { at: 0 });
	}

	/** The pieces of `name` with content `id`; undefined if this browser or another page does not let us keep them. */
	static async open(name: string, id: string, count: number, size: number): Promise<LocalPieces | undefined> {
		let file: File | undefined;
		try {
			const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIR, { create: true }) as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> };
			for await (const k of dir.keys()) if (k.startsWith(`${name}-`) && !k.startsWith(`${name}-${id}`)) await dir.removeEntry(k).catch(() => {});
			file = await openSync(dir, `${name}-${id}`, 15);
			return new LocalPieces(file, await openSync(dir, `${name}-${id}.map`, 15), count, size);
		} catch {
			file?.close();
			return undefined;
		}
	}

	has(p: number): boolean {
		return this.#have[p] === 1;
	}

	/** Reads into `out` what is at `from` of piece p; false if it is not there. */
	read(p: number, from: number, out: Uint8Array): boolean {
		if (!this.has(p)) return false;
		const at = p * this.#size + from;
		if (out.length !== PAGE.length) return this.#file.read(out, { at }) === out.length;
		if (this.#file.read(PAGE, { at }) !== PAGE.length) return false;
		out.set(PAGE);
		return true;
	}

	/** False if there is no room. */
	put(p: number, b: Uint8Array): boolean {
		if (this.has(p)) return true;
		try {
			if (this.#file.write(b, { at: p * this.#size }) !== b.length) return false;
		} catch {
			return false;
		}
		this.#have[p] = 1;
		// The map is written after what it speaks of.
		this.#timer ||= setTimeout(() => {
			this.#timer = 0;
			try {
				this.#file.flush();
				this.#map.write(this.#have, { at: 0 });
				this.#map.flush();
			} catch {}
		}, 1500) as unknown as number;
		return true;
	}
}

/** A short name for a content that is known by its address and its index. */
export async function idOf(text: string): Promise<string> {
	return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).subarray(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Fetches a file that never changes. One that comes packed (unpack.ts) is kept as it is: the browser's own cache often gives up files of this size. */
export async function fetchKept(url: string): Promise<Response> {
	const cache = typeof caches === "undefined" ? undefined : await caches.open(DIR).catch(() => undefined);
	const old = await cache?.match(url).catch(() => undefined);
	if (old) return old;
	const r = await fetch(url);
	if (cache && r.ok && r.headers.has("X-Packed")) {
		const copy = r.clone();
		void cache.put(url, copy).catch(() => {});
	}
	return r;
}

/** Gives up kept files that are not under `base`. */
export async function forgetOthers(base: string): Promise<void> {
	if (typeof caches === "undefined") return;
	const cache = await caches.open(DIR);
	for (const k of await cache.keys()) if (!k.url.startsWith(base)) await cache.delete(k);
}
