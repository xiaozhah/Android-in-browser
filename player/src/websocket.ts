// A WebSocket that Android opens becomes one of the browser's own: the site then decides by the Origin, not by CORS, so
// many answer that fetch() may not read. The page's end of Android's connection speaks RFC 6455; the browser speaks it
// with the site, and passes whole messages only. A page cannot send headers of its own along (tokens, cookies).
import { join } from "./tls.ts";

type Bytes = Uint8Array<ArrayBuffer>;
const enc = new TextEncoder(), MAX = 32 << 20;

/** The answer to a client's Sec-WebSocket-Key. */
export async function acceptOf(key: string): Promise<string> {
	return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-1", enc.encode(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)))));
}

const frame = (op: number, b: Uint8Array): Bytes => {
	const n = b.length;
	return join([0x80 | op], n < 126 ? [n] : n < 65536 ? [126, n >> 8, n & 255] : [127, 0, 0, 0, 0, n >>> 24, n >> 16 & 255, n >> 8 & 255, n & 255], b);
};

export interface Bridge {
	/** Android has been told that the socket is open: what the site said meanwhile goes out. */
	start(): void;
	data(b: Uint8Array): void;
	destroy(): void;
}

/** Opens the site's socket; resolves once it is open, with the protocol it chose. `end`: Android's connection is over. */
export function openSocket(url: string, protocols: string[], write: (b: Bytes) => void, finish: () => void): Promise<{ protocol: string; bridge: Bridge }> {
	const ws = new WebSocket(url, protocols);
	ws.binaryType = "arraybuffer";
	let early: (() => void)[] | undefined = [];
	const later = (f: () => void) => { if (early) early.push(f); else f(); };
	const send = (b: Bytes) => later(() => write(b)), end = () => later(finish);
	let input: Bytes = new Uint8Array(0), parts: Bytes[] = [], kind = 0, size = 0, over = false;
	const stop = (code = 1000) => {
		if (over) return;
		over = true;
		send(frame(8, new Uint8Array([code >> 8, code & 255])));
		ws.close();
		end();
	};
	function message(op: number, fin: boolean, b: Bytes): void {
		if (op === 8) return stop(b.length >= 2 ? b[0]! << 8 | b[1]! : 1000);
		if (op === 9) return send(frame(10, b));
		if (op === 10) return;
		if (op) kind = op;
		parts.push(b);
		if ((size += b.length) > MAX) return stop(1009);
		if (!fin) return;
		const all = join(...parts);
		parts = [];
		size = 0;
		ws.send(kind === 1 ? new TextDecoder().decode(all) : all);
	}
	const bridge: Bridge = {
		start() { const all = early ?? []; early = undefined; for (const f of all) f(); },
		data(b) {
			input = join(input, b);
			while (!over && input.length >= 2) {
				const v = new DataView(input.buffer), op = input[0]! & 15;
				let n = input[1]! & 127, at = 2;
				if (n === 126) { if (input.length < 4) return; n = v.getUint16(2); at = 4; }
				else if (n === 127) { if (input.length < 10) return; n = v.getUint32(2) * 2 ** 32 + v.getUint32(6); at = 10; }
				// A client masks all it sends, and no extension was agreed to.
				if (!(input[1]! & 128) || input[0]! & 0x70) return stop(1002);
				if (n > MAX) return stop(1009);
				if (input.length < at + 4 + n) return;
				const mask = input.subarray(at, at + 4), body = input.slice(at + 4, at + 4 + n);
				for (let i = 0; i < n; i++) body[i]! ^= mask[i & 3]!;
				const fin = !!(input[0]! & 128);
				input = input.slice(at + 4 + n);
				message(op, fin, body);
			}
		},
		destroy() { over = true; ws.close(); },
	};
	return new Promise((ok, fail) => {
		ws.onopen = () => ok({ protocol: ws.protocol, bridge });
		ws.onerror = () => fail(new Error("the site's socket did not open"));
		ws.onmessage = ({ data }) => { if (!over) send(typeof data === "string" ? frame(1, enc.encode(data)) : frame(2, new Uint8Array(data))); };
		ws.onclose = (e) => { fail(new Error("closed")); stop(e.code === 1005 || e.code === 1006 ? 1000 : e.code); };
	});
}
