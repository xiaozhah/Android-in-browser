// The internet of a phone in a plain page, without a server or an app: the kernel's Wisp packets end here (net-wisp.ts),
// and what Android asks of a site becomes the browser's own fetch() (http.ts). For https the page has to be the site for
// Android, with a certificate of the phone's own authority (tls.ts). Only HTTP can be carried like this: no UDP and no
// other ports.
import { files, HttpConnection } from "./http.ts";
import { isDirect, Relay } from "./relay.ts";
import { identity, newAuthority, TlsServer, type Authority, type Identity } from "./tls.ts";

const CREDIT = 128, CONNECT = 1, DATA = 2, CONTINUE = 3, CLOSE = 4, PAUSE = 5, RESUME = 6;
const REFUSED = 0x44, DONE = 2, FAILED = 3;

interface Stream { data(b: Uint8Array): void; http?: HttpConnection; got: number }

/** The phone's authority, made at the first start and kept on this device. */
async function authority(): Promise<Authority> {
	const db = await new Promise<IDBDatabase>((ok, fail) => {
		const r = indexedDB.open("network", 1);
		r.onupgradeneeded = () => r.result.createObjectStore("keys");
		r.onsuccess = () => ok(r.result);
		r.onerror = () => fail(r.error);
	});
	const ask = <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>) => new Promise<T>((ok, fail) => {
		const r = f(db.transaction("keys", mode).objectStore("keys"));
		r.onsuccess = () => ok(r.result);
		r.onerror = () => fail(r.error);
	});
	const kept = await ask<Authority | undefined>("readonly", (s) => s.get("authority"));
	if (kept) return kept;
	const made = await newAuthority();
	await ask("readwrite", (s) => s.put(made, "authority"));
	return made;
}

onmessage = async ({ data: { port, log, relay: server, name, file } }: MessageEvent<{ port: MessagePort; log: boolean; relay?: string | MessagePort; name?: string; file?: Blob }>) => {
	if (name && file) return void files.set(name, file);
	const ca = await authority().catch(() => newAuthority()), ids = new Map<string, Promise<Identity>>();
	const say = log ? (line: string) => postMessage({ line }) : undefined;
	const relay = server ? new Relay(server, (b) => port.postMessage(b, [b]), say) : undefined;
	const refused = (url: string) => postMessage({ url });
	const idOf = (host: string) => {
		let id = ids.get(host);
		if (!id) {
			if (ids.size >= 256) ids.delete(ids.keys().next().value!);
			ids.set(host, id = identity(ca, host));
		}
		return id;
	};
	let streams = new Map<number, Stream>();
	const packet = (type: number, id: number, body: Uint8Array | number[]) => {
		const b = new Uint8Array(5 + body.length);
		b[0] = type;
		new DataView(b.buffer).setUint32(1, id, true);
		b.set(body, 5);
		port.postMessage(b.buffer, [b.buffer]);
	};
	const credit = (id: number) => packet(CONTINUE, id, [CREDIT, 0, 0, 0]);

	function connect(id: number, name: string, to: number): void {
		const all = streams, open = () => all.get(id) === s;
		const send = (b: Uint8Array) => {
			for (let i = 0; i < b.length && open(); i += 32768) packet(DATA, id, b.subarray(i, i + 32768));
		};
		const over = (reason: number) => {
			if (!open()) return;
			all.delete(id);
			packet(CLOSE, id, [reason]);
		};
		const named = /[a-z]/i.test(name) ? name.toLowerCase().replace(/\.$/, "") : undefined;
		let s: Stream;
		if (to === 80 && named) {
			const http = new HttpConnection(named, { send, end: () => over(DONE), log: say, refused });
			s = { got: 0, http, data: (b) => http.data(b) };
		} else if (to === 443) {
			const tls = new TlsServer({
				send,
				data: (b) => s.http?.data(b),
				end(e) {
					if (!e) return s.http?.finish();
					say?.(`${named ?? name}: ${e.message}`);
					s.http?.destroy();
					over(FAILED);
				},
				async identity(asked) {
					const host = named ?? asked;
					if (!host) throw new Error("no name");
					s.http = new HttpConnection(host, { send: (b) => tls.write(b), end: () => void tls.close().then(() => over(DONE)), log: say, refused });
					return idOf(host);
				},
			});
			s = { got: 0, data: (b) => void tls.receive(b) };
		} else return packet(CLOSE, id, [REFUSED]);
		all.set(id, s);
	}

	port.onmessage = ({ data }: MessageEvent<ArrayBuffer | { t: "open" | "close" }>) => {
		if (!(data instanceof ArrayBuffer)) {
			for (const s of streams.values()) s.http?.destroy();
			streams = new Map();
			relay?.reset();
			if (data.t === "open") credit(0);
			return;
		}
		const v = new DataView(data), id = v.getUint32(1, true), s = streams.get(id);
		if (relay?.has(id)) {
			if (v.getUint8(0) <= CLOSE || relay.waits) relay.send(data);
			return;
		}
		switch (v.getUint8(0)) {
		case CONNECT: {
			const name = new TextDecoder().decode(new Uint8Array(data, 8)), to = v.getUint16(6, true);
			if (relay && (v.getUint8(5) !== 1 || !isDirect(name.toLowerCase(), to))) return relay.send(data);
			if (v.getUint8(5) !== 1) return packet(CLOSE, id, [REFUSED]);
			return connect(id, name, to);
		}
		case DATA:
			if (!s) return;
			if (++s.got % (CREDIT / 2) === 0) credit(id);
			return s.data(new Uint8Array(data, 5));
		case CLOSE:
			streams.delete(id);
			return s?.http?.destroy();
		case PAUSE: return s?.http?.pause(true);
		case RESUME: return s?.http?.pause(false);
		}
	};
	postMessage({ ca: ca.cert });
};
