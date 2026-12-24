// One of Android's HTTP/1.1 connections, answered with the browser's own fetch(): the request goes out on the device's
// own network, straight to the site. A page may read an answer only where the site allows other pages to (CORS); where it
// does not, Android is told so.
import { join } from "./tls.ts";
import { acceptOf, openSocket, type Bridge } from "./websocket.ts";

export interface HttpEvents {
	send(b: Uint8Array): Promise<void> | void;
	/** The connection is over once all is sent. */
	end(): void;
	log?(line: string): void;
	/** Someone went to a page that only the browser itself can show. */
	refused?(url: string): void;
}

const enc = new TextEncoder(), latin1 = new TextDecoder("latin1");
const MAX_HEAD = 64 * 1024, MAX_BODY = 32 << 20;
/** Of this connection alone, or the browser's to set. */
const OWN = /^(host|connection|keep-alive|transfer-encoding|content-length|te|trailer|upgrade|expect|user-agent|accept-encoding|accept-charset|cookie2?|origin|referer|date|dnt|via|priority|upgrade-insecure-requests|cache-control|pragma|if-.*|sec-.*|proxy-.*|access-control-.*)$/;
/** Sent without asking the site first. */
const SIMPLE = /^(accept|accept-language)$/;
/** Android asks these whether there is internet; a page cannot read their answer, and knows it anyway. */
const PROBE = /^\/(generate_204|gen_204)\b/;

/** Files of the visitor's that Android may read once, under names nobody can guess: http://FILES/NAME. */
export const FILES = "files.page.internal", files = new Map<string, Blob>();

interface Request { method: string; path: string; headers: [string, string][]; close: boolean; body: Uint8Array<ArrayBuffer> }
class Bad extends Error { status: number; constructor(status: number, why: string) { super(why); this.status = status; } }

/** Names on this device or in the visitor's own network, which Android is not to reach through the page. */
export const isPrivate = (host: string) => !host.includes(".") || /^[\d.]+$|:|\.(localhost|local|internal|lan|home|arpa)$/.test(host);

const isSocket = (r: Request) => r.method === "GET" && r.headers.some(([k, v]) => k === "upgrade" && /^websocket$/i.test(v));

export class HttpConnection {
	#host: string; #ev: HttpEvents;
	#in: Uint8Array<ArrayBuffer> = new Uint8Array(0); #queue: Request[] = [];
	#running = false; #last = false; #abort = new AbortController(); #wake?: () => void; #paused = false; #socket?: Bridge;
	constructor(host: string, ev: HttpEvents) { this.#host = host; this.#ev = ev; }

	data(b: Uint8Array): void {
		if (this.#socket) return this.#socket.data(b);
		if (this.#last) return;
		this.#in = join(this.#in, b);
		try {
			for (let r; !this.#last && (r = this.#parse());) {
				this.#last = r.close;
				this.#queue.push(r);
				// What follows is the socket's, once it is open; until then a client sends nothing.
				if (isSocket(r)) break;
			}
		} catch (e) {
			this.#last = true;
			this.#queue.push({ method: "BAD", path: String((e as Bad).status ?? 400), headers: [], close: true, body: this.#in.slice(0, 0) });
		}
		void this.#run();
	}
	/** Android sends no more. */
	finish(): void { this.#last = true; void this.#run(); }
	destroy(): void { this.#last = true; this.#abort.abort(); this.#socket?.destroy(); this.pause(false); }
	pause(on: boolean): void {
		this.#paused = on;
		if (!on) this.#wake?.();
	}

	#parse(): Request | undefined {
		const text = latin1.decode(this.#in.subarray(0, MAX_HEAD)), end = text.indexOf("\r\n\r\n");
		if (end < 0) {
			if (this.#in.length >= MAX_HEAD) throw new Bad(431, "a long head");
			return;
		}
		const lines = text.slice(0, end).split("\r\n"), m = /^([A-Z]+) (\S+) HTTP\/1\.([01])$/.exec(lines[0]!);
		if (!m) throw new Bad(400, "no request");
		const headers = lines.slice(1).map((l): [string, string] => {
			const i = l.indexOf(":");
			if (i <= 0) throw new Bad(400, "no header");
			return [l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()];
		});
		const get = (n: string) => headers.find(([k]) => k === n)?.[1];
		let at = end + 4, body: Uint8Array<ArrayBuffer>;
		if (/chunked/i.test(get("transfer-encoding") ?? "")) {
			const parts: Uint8Array[] = [];
			for (let total = 0; ;) {
				const nl = latin1.decode(this.#in.subarray(at, at + 1024)).indexOf("\r\n");
				if (nl < 0) return;
				const n = parseInt(latin1.decode(this.#in.subarray(at, at + nl)), 16);
				if (!(n >= 0)) throw new Bad(400, "no chunk");
				if ((total += n) > MAX_BODY) throw new Bad(413, "a long body");
				if (this.#in.length < at + nl + 4 + n) return;
				parts.push(this.#in.subarray(at + nl + 2, at + nl + 2 + n));
				at += nl + 4 + n;
				if (!n) break;
			}
			body = join(...parts);
		} else {
			const n = Number(get("content-length") ?? 0);
			if (!(n >= 0)) throw new Bad(400, "no length");
			if (n > MAX_BODY) throw new Bad(413, "a long body");
			if (this.#in.length < at + n) {
				if (/100-continue/i.test(get("expect") ?? "") && this.#in.length === at) void this.#ev.send(enc.encode("HTTP/1.1 100 Continue\r\n\r\n"));
				return;
			}
			body = this.#in.slice(at, at += n);
		}
		this.#in = this.#in.slice(at);
		const connection = get("connection") ?? "";
		return { method: m[1]!, path: m[2]!.replace(/^https?:\/\/[^/]*/i, "") || "/", headers, close: m[3] === "0" ? !/keep-alive/i.test(connection) : /close/i.test(connection), body };
	}

	async #run(): Promise<void> {
		if (this.#running) return;
		this.#running = true;
		try {
			while (this.#queue.length && !this.#abort.signal.aborted) await this.#answer(this.#queue.shift()!);
		} catch (e) {
			// Part of an answer is sent: only the end of the connection can say that the rest is missing.
			this.#ev.log?.(`${this.#host}: ${e}`);
			this.#last = true;
			this.#queue = [];
		}
		this.#running = false;
		if (this.#last && !this.#queue.length) this.#ev.end();
	}

	async #reply(r: Request, status: number, text = "", headers: string[] = []): Promise<void> {
		const b = enc.encode(text);
		await this.#ev.send(join(enc.encode([`HTTP/1.1 ${status} ${status < 400 ? "OK" : "Error"}`, ...headers, ...(status === 204 ? [] : ["Content-Type: text/html; charset=utf-8", `Content-Length: ${b.length}`]), `Connection: ${r.close ? "close" : "keep-alive"}`, "", ""].join("\r\n")), r.method === "HEAD" ? [] : b));
	}

	/** Asks the site; a plain request is tried again without the headers that the site must first agree to. */
	async #fetch(r: Request): Promise<Response> {
		const own = r.headers.filter(([k]) => !OWN.test(k));
		const ask = (headers: [string, string][]) => fetch(`https://${this.#host}${r.path}`, {
			method: r.method, headers, body: r.body.length ? r.body : undefined, signal: this.#abort.signal,
			mode: "cors", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
		});
		try {
			return await ask(own);
		} catch (e) {
			const simple = own.filter(([k]) => SIMPLE.test(k));
			if ((r.method !== "GET" && r.method !== "HEAD") || simple.length === own.length || own.some(([k]) => /^(authorization|range)$/.test(k)) || this.#abort.signal.aborted) throw e;
			return await ask(simple);
		}
	}

	async #upgrade(r: Request): Promise<void> {
		const get = (n: string) => r.headers.find(([k]) => k === n)?.[1] ?? "";
		try {
			if (isPrivate(this.#host)) throw new Error("not a site on the internet");
			// A page cannot send these along, and a site that wants them would only refuse later.
			if (get("authorization") || get("cookie")) throw new Error("the app signs in by a header, which a page cannot send");
			const { protocol, bridge } = await openSocket(`wss://${this.#host}${r.path}`, get("sec-websocket-protocol").split(",").map((p) => p.trim()).filter(Boolean), (b) => void this.#ev.send(b), () => { this.#last = true; this.#ev.end(); });
			if (this.#abort.signal.aborted) return bridge.destroy();
			await this.#ev.send(enc.encode(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${await acceptOf(get("sec-websocket-key"))}`, ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []), "", ""].join("\r\n")));
			this.#ev.log?.(`socket ${this.#host}: open`);
			this.#socket = bridge;
			bridge.start();
			if (this.#in.length) bridge.data(this.#in);
		} catch (e) {
			this.#ev.log?.(`socket ${this.#host}: ${e}`);
			this.#last = r.close = true;
			await this.#reply(r, 502);
		}
	}

	async #answer(r: Request): Promise<void> {
		if (r.method === "BAD") return this.#reply(r, Number(r.path));
		if (isSocket(r)) return this.#upgrade(r);
		if (this.#host === FILES) return this.#file(r);
		const get = (n: string) => r.headers.find(([k]) => k === n)?.[1];
		if (PROBE.test(r.path) && navigator.onLine !== false) return this.#reply(r, 204);
		// A page inside Android asks whether it may ask: the site itself decides, when the browser asks it.
		const origin = get("origin"), allow = origin ? [`Access-Control-Allow-Origin: ${origin}`, "Vary: Origin", "Access-Control-Expose-Headers: *"] : [];
		if (r.method === "OPTIONS" && get("access-control-request-method"))
			return this.#reply(r, 204, "", [...allow, `Access-Control-Allow-Methods: ${get("access-control-request-method")}`, `Access-Control-Allow-Headers: ${get("access-control-request-headers") ?? "*"}`]);
		let res: Response;
		try {
			if (isPrivate(this.#host)) throw new Error("not a site on the internet");
			res = await this.#fetch(r);
		} catch (e) {
			if (this.#abort.signal.aborted) return;
			this.#ev.log?.(`${r.method} ${this.#host}: ${e}`);
			if (r.method === "GET" && !isPrivate(this.#host) && (get("sec-fetch-dest") ?? (/^text\/html/.test(get("accept") ?? "") ? "document" : "")) === "document") this.#ev.refused?.(`https://${this.#host}${r.path}`);
			return this.#reply(r, 502, `<!doctype html><meta name=viewport content="width=device-width"><title>Not reachable from a web page</title><body style="font:17px sans-serif;margin:2em"><h3>${this.#host.replace(/[^\w.-]/g, "")}</h3><p>This phone runs in a web page and uses the browser's own connection. The browser lets a page read only the sites that allow it, and this one does not, or it cannot be reached.</p>`);
		}
		this.#ev.log?.(`${r.method} ${this.#host}: ${res.status}`);
		const bare = r.method === "HEAD" || res.status === 204 || res.status === 304 || !res.body;
		const head = [`HTTP/1.1 ${res.status} ${res.statusText || "OK"}`, ...allow];
		res.headers.forEach((v, k) => { if (!/^(content-(encoding|length)|transfer-encoding|connection|keep-alive|access-control-.*|alt-svc|strict-transport-security)$/.test(k)) head.push(`${k}: ${v}`); });
		// The browser has unpacked it, and does not always say that it did; the length sent is only true of what is not packed.
		if (!bare) head.push("Transfer-Encoding: chunked");
		await this.#ev.send(enc.encode([...head, `Connection: ${r.close ? "close" : "keep-alive"}`, "", ""].join("\r\n")));
		if (bare) return void res.body?.cancel().catch(() => {});
		await this.#pipe(res.body!, (b) => join(enc.encode(`${b.length.toString(16)}\r\n`), b, [13, 10]));
		await this.#ev.send(enc.encode("0\r\n\r\n"));
	}

	/** No faster than Android takes it. */
	async #pipe(from: ReadableStream<Uint8Array>, wrap: (b: Uint8Array) => Uint8Array): Promise<void> {
		for (const reader = from.getReader(); ;) {
			while (this.#paused && !this.#abort.signal.aborted) await new Promise<void>((go) => { this.#wake = go; });
			if (this.#abort.signal.aborted) return void reader.cancel().catch(() => {});
			const { done, value } = await reader.read();
			if (done) return;
			if (value.length) await this.#ev.send(wrap(value));
		}
	}

	async #file(r: Request): Promise<void> {
		const name = r.path.slice(1), file = files.get(name);
		if (r.method !== "GET" || !file) return this.#reply(r, 404);
		files.delete(name);
		await this.#ev.send(enc.encode(["HTTP/1.1 200 OK", "Content-Type: application/octet-stream", `Content-Length: ${file.size}`, `Connection: ${r.close ? "close" : "keep-alive"}`, "", ""].join("\r\n")));
		await this.#pipe(file.stream(), (b) => b);
	}
}
