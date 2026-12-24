// Writes a paused machine to a file. First 4 KiB that say what it is (written last, so half a file never counts), then
// the graphics state as it is read back, then the rest of a snapshot as decodeSnapshotStream reads it (saved.ts read()
// puts the parts in its order).
import { openSync, savedDir } from "./slots.ts";

const CHUNK = 65536, PAGE = 4096;

/** The parts of the graphics state on their way here: the page's thread reads them back and may wait for room. */
export const RING = { slots: 8, slot: 1 << 20, HEAD: 0, TAIL: 1, FAILED: 2, INFO: 4, bytes: 4096 };
/** Space in the file for the graphics state: while the page's thread waits, the browser cannot make the file longer. */
export const ROOM = 384 << 20;

export interface SaveJob { /** The save before, given up once this one is complete. */ other: string; label: string; prefix: Uint8Array; graphics: number; memory: Uint8Array; free: Uint8Array; chunks: Uint32Array }
export type SaveMessage = { open: string; ring: SharedArrayBuffer } | { job: SaveJob } | { close: true };

type File = Awaited<ReturnType<typeof openSync>>;
let f: File | undefined, whole = false;

function close(): void {
	f?.close();
	f = undefined;
}

/** Writes what comes through the ring until its end (a length of -1), and says whether all of it was written. */
function graphics(f: File, ring: SharedArrayBuffer): boolean {
	const c = new Int32Array(ring, 0, RING.bytes / 4), b = new Uint8Array(ring, RING.bytes);
	// Not every browser writes from shared memory.
	const own = new Uint8Array(RING.slot);
	for (let i = 0; ; i++) {
		while (Atomics.load(c, RING.HEAD) === i) Atomics.wait(c, RING.HEAD, i);
		const k = i % RING.slots, n = c[RING.INFO + k * 2 + 1]!;
		if (n >= 0 && !Atomics.load(c, RING.FAILED)) {
			try {
				own.set(b.subarray(k * RING.slot, k * RING.slot + n));
				if (f.write(own.subarray(0, n), { at: PAGE + c[RING.INFO + k * 2]! }) !== n) throw new Error("the storage is full");
			} catch {
				Atomics.store(c, RING.FAILED, 1);
			}
		}
		Atomics.store(c, RING.TAIL, i + 1);
		if (n < 0) return !Atomics.load(c, RING.FAILED);
	}
}

async function rest(f: File, { other, label, prefix, graphics, memory, free, chunks }: SaveJob): Promise<number> {
	let at = PAGE + Math.ceil(graphics / PAGE) * PAGE;
	const put = (b: Uint8Array) => {
		if (f.write(b, { at }) !== b.length) throw new Error("the storage is full");
		at += b.length;
	};
	put(prefix);
	const per = 64, out = new Uint8Array(per * (CHUNK + 4)), view = new DataView(out.buffer);
	for (let i = 0; i < chunks.length; i += per) {
		const n = Math.min(per, chunks.length - i);
		for (let k = 0, p = 0; k < n; k++, p += CHUNK + 4) {
			const c = chunks[i + k]!, bits = (free[c * 2] ?? 0) | (free[c * 2 + 1] ?? 0) << 8;
			view.setUint32(p, c, true);
			out.set(memory.subarray(c * CHUNK, (c + 1) * CHUNK), p + 4);
			if (bits) for (let j = 0; j < 16; j++) if (bits >> j & 1) out.fill(0, p + 4 + j * PAGE, p + 4 + (j + 1) * PAGE);
		}
		put(n === per ? out : out.subarray(0, n * (CHUNK + 4)));
	}
	f.truncate(at);
	f.flush();
	f.write(new TextEncoder().encode(label), { at: 0 });
	f.flush();
	close();
	const o = await openSync(await savedDir(), other);
	o.truncate(0);
	o.close();
	return at;
}

if (typeof WorkerGlobalScope !== "undefined" && self.name === "save") onmessage = async ({ data: m }: MessageEvent<SaveMessage>) => {
	try {
		if ("open" in m) {
			close();
			f = await openSync(await savedDir(), m.open);
			f.write(new Uint8Array(PAGE), { at: 0 });
			if (f.getSize() < PAGE + ROOM) f.truncate(PAGE + ROOM);
			f.flush();
			postMessage({ bytes: 0 });
			whole = graphics(f, m.ring);
		} else if ("job" in m) {
			if (!whole) throw new Error("the graphics state could not be written");
			postMessage({ bytes: await rest(f!, m.job) });
		}
		else {
			f?.truncate(0);
			close();
			postMessage({ bytes: 0 });
		}
	} catch (err) {
		close();
		postMessage({ error: String(err) });
	}
};
