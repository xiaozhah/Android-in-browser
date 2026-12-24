// The rest of the internet, through a relay: the iPhone app around the page, or a Wisp server that the visitor has set.
// What a page cannot reach by itself goes
// there as it is. https stays closed from Android to the site; the relay learns names and amounts only.
const CONNECT = 1, CONTINUE = 3, CLOSE = 4, FAILED = 3, RETRY = 5000;

/** Sites that let any page read them. They cost the relay nothing, and an app's file is large. */
const DIRECT = /^(packages\.codeberg\.org|raw\.githubusercontent\.com|cdn\.jsdelivr\.net|tile\.openstreetmap\.org|([\w-]+\.)?open-meteo\.com|files\.page\.internal)$/;
export const isDirect = (host: string | undefined, port: number) => !!host && (port === 443 || port === 80) && DIRECT.test(host);

/** What the relay needs of a WebSocket. */
interface Way { onmessage: ((e: MessageEvent<ArrayBuffer>) => void) | null; onclose: (() => void) | null; send(b: ArrayBuffer): void; close(): void }

function wayOf(to: string | MessagePort): Way {
	if (typeof to === "string") {
		const ws = new WebSocket(to);
		ws.binaryType = "arraybuffer";
		return ws as Way;
	}
	const way: Way = { onmessage: null, onclose: null, send: (b) => to.postMessage(b, [b]), close: () => to.postMessage({ t: "close" }) };
	to.onmessage = (e) => way.onmessage?.(e);
	to.postMessage({ t: "open" });
	return way;
}

export class Relay {
	/** It can be asked to wait (PAUSE and RESUME, not in Wisp v1). */
	readonly waits: boolean;
	#url: string | MessagePort; #toAndroid: (b: ArrayBuffer) => void; #log: ((line: string) => void) | undefined;
	#ws: Way | undefined; #ready = false; #waiting: ArrayBuffer[] = []; #streams = new Set<number>(); #failed = -RETRY;
	constructor(url: string | MessagePort, toAndroid: (b: ArrayBuffer) => void, log?: (line: string) => void) {
		this.#url = url;
		this.waits = typeof url !== "string";
		this.#toAndroid = toAndroid;
		this.#log = log;
	}

	has(id: number): boolean { return this.#streams.has(id); }

	/** One of Android's packets: a CONNECT, or one of a stream that has() is true for. */
	send(b: ArrayBuffer): void {
		const v = new DataView(b), type = v.getUint8(0), id = v.getUint32(1, true);
		if (type === CONNECT) this.#streams.add(id);
		if (type === CLOSE) this.#streams.delete(id);
		if (!this.#ws && !this.#open()) return this.#lost();
		if (this.#ready) this.#ws!.send(b);
		else this.#waiting.push(b);
	}

	/** Android's network starts anew. */
	reset(): void {
		const ws = this.#ws;
		this.#ws = undefined;
		this.#ready = false;
		this.#waiting = [];
		this.#streams.clear();
		ws?.close();
	}

	#open(): boolean {
		if (performance.now() - this.#failed < RETRY) return false;
		let ws: Way;
		try { ws = wayOf(this.#url); } catch { return false; }
		this.#ws = ws;
		ws.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
			if (this.#ws !== ws || data.byteLength < 5) return;
			const v = new DataView(data), type = v.getUint8(0), id = v.getUint32(1, true);
			// Its first packet says that it is there.
			if (!id && type === CONTINUE && !this.#ready) {
				this.#ready = true;
				this.#log?.("relay: open");
				for (const b of this.#waiting.splice(0)) ws.send(b);
				return;
			}
			if (!this.#streams.has(id)) return;
			if (type === CLOSE) this.#streams.delete(id);
			this.#toAndroid(data);
		};
		ws.onclose = () => {
			if (this.#ws !== ws) return;
			if (!this.#ready) this.#failed = performance.now();
			this.#log?.("relay: closed");
			this.#ws = undefined;
			this.#ready = false;
			this.#lost();
		};
		return true;
	}

	#lost(): void {
		this.#waiting = [];
		for (const id of this.#streams) {
			const b = new Uint8Array([CLOSE, 0, 0, 0, 0, FAILED]);
			new DataView(b.buffer).setUint32(1, id, true);
			this.#toAndroid(b.buffer);
		}
		this.#streams.clear();
	}
}
