// The server's end of TLS 1.3 (RFC 8446), as much of it as Android's clients need: TLS_AES_128_GCM_SHA256, key shares on
// P-256 or X25519, an ECDSA P-256 certificate, no resumption. And the certificates themselves: an authority made on this
// device for this phone alone, and one certificate for each host. All cryptography is the browser's own.
type Bytes = Uint8Array<ArrayBuffer>;

const subtle = crypto.subtle, enc = new TextEncoder();
const EC = { name: "ECDSA", namedCurve: "P-256" }, SIGN = { name: "ECDSA", hash: "SHA-256" };

export const join = (...parts: (Uint8Array | number[])[]): Bytes => {
	const b = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) { b.set(p, at); at += p.length; }
	return b;
};
const u16 = (n: number) => [n >> 8 & 255, n & 255];
const u24 = (n: number) => [n >> 16 & 255, n >> 8 & 255, n & 255];

// ---- certificates (DER)
const der = (tag: number, ...parts: (Uint8Array | number[])[]): Bytes => {
	const b = join(...parts), n = b.length;
	return join([tag], n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, ...u16(n)], b);
};
const oid = (...b: number[]) => der(6, b);
const ECDSA_SHA256 = der(0x30, oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2));
const nameOf = (cn: string) => der(0x30, der(0x31, der(0x30, oid(0x55, 4, 3), der(0x0c, enc.encode(cn)))));
/** The authority's name. Android finds an authority by a hash of it (direct.ts, CA_FILE). */
const CA_NAME = nameOf("Android in Browser: this phone only");
const time = (ms: number) => der(0x18, enc.encode(new Date(ms).toISOString().replace(/\.\d+|[-:T]/g, "")));
const DAY = 86400000;

/** An unsigned number as DER has it: no needless zeros, and one where the first bit is set. */
const integer = (b: Uint8Array) => {
	let i = 0;
	while (i < b.length - 1 && !b[i]) i++;
	return der(2, b[i]! & 128 ? [0] : [], b.subarray(i));
};
const sign = async (key: CryptoKey, data: Bytes) => {
	const s = new Uint8Array(await subtle.sign(SIGN, key, data));
	return der(0x30, integer(s.subarray(0, 32)), integer(s.subarray(32)));
};

async function certificate(subject: Bytes, days: number, key: CryptoKey, by: CryptoKey, extensions: Bytes[]): Promise<Bytes> {
	const serial = crypto.getRandomValues(new Uint8Array(16)), now = Date.now();
	serial[0] = serial[0]! & 127 | 64;
	const body = der(0x30, der(0xa0, der(2, [2])), der(2, serial), ECDSA_SHA256, CA_NAME, der(0x30, time(now - 2 * DAY), time(now + days * DAY)),
		subject, new Uint8Array(await subtle.exportKey("spki", key)), der(0xa3, der(0x30, ...extensions)));
	return der(0x30, body, ECDSA_SHA256, der(3, [0], await sign(by, body)));
}
const extension = (id: number, critical: boolean, value: Bytes) => der(0x30, oid(0x55, 0x1d, id), critical ? der(1, [255]) : [], der(4, value));

/** The phone's own authority. Its private key cannot be read out, not even by this page. */
export interface Authority { cert: Bytes; key: CryptoKey }
export async function newAuthority(): Promise<Authority> {
	const k = await subtle.generateKey(EC, false, ["sign", "verify"]);
	// It may sign certificates (keyCertSign), but no further authorities (pathlen 0).
	return { key: k.privateKey, cert: await certificate(CA_NAME, 3650, k.publicKey, k.privateKey, [extension(19, true, der(0x30, der(1, [255]), der(2, [0]))), extension(15, true, der(3, [2, 4]))]) };
}
export interface Identity { cert: Bytes; key: CryptoKey }
export async function identity(ca: Authority, host: string): Promise<Identity> {
	const k = await subtle.generateKey(EC, false, ["sign", "verify"]);
	return { key: k.privateKey, cert: await certificate(der(0x30), 90, k.publicKey, ca.key, [
		extension(19, true, der(0x30)), extension(15, true, der(3, [7, 0x80])),
		extension(37, false, der(0x30, oid(0x2b, 6, 1, 5, 5, 7, 3, 1))), extension(17, true, der(0x30, der(0x82, enc.encode(host)))),
	]) };
}

// ---- the connection
const hash = async (b: Bytes) => new Uint8Array(await subtle.digest("SHA-256", b));
const hmac = async (key: Bytes, data: Bytes) =>
	new Uint8Array(await subtle.sign("HMAC", await subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), data));
const expand = async (secret: Bytes, label: string, context: Uint8Array, length: number) => {
	const l = enc.encode(`tls13 ${label}`);
	return (await hmac(secret, join(u16(length), [l.length], l, [context.length], context, [1]))).slice(0, length);
};
const ZERO = new Uint8Array(32), NONE = new Uint8Array(0);

/** One direction's keys; each record has the next number. */
class Keys {
	#secret: Bytes; #key!: CryptoKey; #iv!: Bytes; #n = 0;
	private constructor(secret: Bytes) { this.#secret = secret; }
	static async from(secret: Bytes): Promise<Keys> {
		const k = new Keys(secret);
		await k.#set();
		return k;
	}
	async #set() {
		this.#key = await subtle.importKey("raw", await expand(this.#secret, "key", NONE, 16), "AES-GCM", false, ["encrypt", "decrypt"]);
		this.#iv = await expand(this.#secret, "iv", NONE, 12);
		this.#n = 0;
	}
	async next() { this.#secret = await expand(this.#secret, "traffic upd", NONE, 32); await this.#set(); }
	finished(transcript: Bytes) { return expand(this.#secret, "finished", NONE, 32).then((k) => hmac(k, transcript)); }
	#nonce(additionalData: Bytes) {
		const iv = this.#iv.slice(), v = new DataView(iv.buffer), n = this.#n++;
		v.setUint32(4, v.getUint32(4) ^ Math.floor(n / 2 ** 32));
		v.setUint32(8, v.getUint32(8) ^ n % 2 ** 32);
		return { name: "AES-GCM", iv, additionalData };
	}
	async seal(type: number, data: Uint8Array): Promise<Bytes> {
		const head = new Uint8Array([23, 3, 3, ...u16(data.length + 17)]);
		return join(head, new Uint8Array(await subtle.encrypt(this.#nonce(head), this.#key, join(data, [type]))));
	}
	async open(head: Bytes, body: Bytes): Promise<{ type: number; data: Bytes }> {
		const b = new Uint8Array(await subtle.decrypt(this.#nonce(head), this.#key, body));
		let n = b.length - 1;
		while (n >= 0 && !b[n]) n--;
		if (n < 0) throw new Error("tls: an empty record");
		return { type: b[n]!, data: b.subarray(0, n) };
	}
}

/** Reads numbers and length-prefixed parts; past the end it throws. */
class Reader {
	#b: Uint8Array; #at = 0;
	constructor(b: Uint8Array) { this.#b = b; }
	get left() { return this.#b.length - this.#at; }
	take(n: number): Bytes {
		if (n > this.left) throw new Error("tls: a message is cut short");
		return this.#b.slice(this.#at, this.#at += n) as Bytes;
	}
	num(size: number) { return this.take(size).reduce((v, b) => v * 256 + b, 0); }
	part(size: number) { return this.take(this.num(size)); }
}

export interface TlsEvents {
	/** Bytes for the client. */
	send(b: Bytes): void;
	/** Decrypted bytes from the client. */
	data(b: Bytes): void;
	/** The client says no more, or (with an error) the connection failed. */
	end(error?: Error): void;
	/** The certificate for the name that the client asks for (undefined: it gave none). */
	identity(name: string | undefined): Promise<Identity>;
}

export class TlsServer {
	#ev: TlsEvents;
	#in: Bytes = NONE; #messages: Bytes = NONE; #transcript: Bytes = NONE;
	#read?: Keys; #write?: Keys; #early?: { read: Keys; finished: Bytes };
	#state: "hello" | "finished" | "open" | "done" = "hello";
	#reading: Promise<void> = Promise.resolve(); #writing: Promise<void> = Promise.resolve();
	constructor(ev: TlsEvents) { this.#ev = ev; }

	/** Bytes from the client; resolves when they are dealt with. */
	receive(b: Uint8Array): Promise<void> {
		return this.#reading = this.#reading.then(async () => {
			if (this.#state === "done") return;
			this.#in = join(this.#in, b);
			while (this.#in.length >= 5) {
				const n = this.#in[3]! << 8 | this.#in[4]!;
				if (n > 16640) throw new Error("tls: a record is too long");
				if (this.#in.length < 5 + n) break;
				const head = this.#in.slice(0, 5), body = this.#in.slice(5, 5 + n);
				this.#in = this.#in.slice(5 + n);
				await this.#record(head, body);
			}
		}).catch((e) => {
			if (this.#state === "done") return;
			this.#state = "done";
			this.#ev.end(e as Error);
		});
	}
	/** Encrypts bytes for the client; resolves when they are on their way. */
	write(b: Uint8Array): Promise<void> {
		return this.#writing = this.#writing.then(async () => {
			for (let i = 0; i < b.length && this.#state !== "done"; i += 16384) this.#ev.send(await this.#write!.seal(23, b.subarray(i, i + 16384)));
		});
	}
	/** Says that no more comes (close_notify). */
	close(): Promise<void> {
		return this.#writing = this.#writing.then(async () => { if (this.#write && this.#state !== "done") this.#ev.send(await this.#write.seal(21, new Uint8Array([1, 0]))); });
	}

	async #record(head: Bytes, body: Bytes): Promise<void> {
		let type = head[0]!, data = body;
		if (type === 20) return;
		if (this.#read) {
			if (type !== 23) throw new Error(`tls: a plain record (type ${type})`);
			({ type, data } = await this.#read.open(head, body));
		}
		if (type === 21) {
			if (data[1] === 0) return this.#ev.end();
			throw new Error(`tls: the client's alert ${data[1]}`);
		}
		if (type === 23 && this.#state === "open") return void (data.length && this.#ev.data(data));
		if (type !== 22) throw new Error(`tls: a record of type ${type} out of turn`);
		this.#messages = join(this.#messages, data);
		while (this.#messages.length >= 4) {
			const m = this.#messages, n = m[1]! << 16 | m[2]! << 8 | m[3]!;
			if (n > 65536) throw new Error("tls: a message is too long");
			if (m.length < 4 + n) break;
			this.#messages = m.slice(4 + n);
			await this.#message(m[0]!, m.slice(0, 4 + n));
		}
	}

	async #message(type: number, m: Bytes): Promise<void> {
		if (this.#state === "hello" && type === 1) return this.#hello(m);
		if (this.#state === "finished" && type === 20) {
			const got = m.subarray(4), want = this.#early!.finished;
			if (got.length !== 32 || got.reduce((d, b, i) => d | b ^ want[i]!, 0)) throw new Error("tls: the client's Finished is wrong");
			this.#read = this.#early!.read;
			this.#state = "open";
			return;
		}
		if (this.#state === "open" && type === 24) {
			await this.#read!.next();
			if (m[4]) await (this.#writing = this.#writing.then(async () => { this.#ev.send(await this.#write!.seal(22, new Uint8Array([24, 0, 0, 1, 0]))); await this.#write!.next(); }));
			return;
		}
		throw new Error(`tls: message ${type} out of turn`);
	}

	async #hello(m: Bytes): Promise<void> {
		const r = new Reader(m.subarray(4));
		r.take(34);
		const session = r.part(1), suites = new Reader(r.part(2));
		let aes = false;
		while (suites.left) aes = suites.num(2) === 0x1301 || aes;
		r.part(1);
		const ext = new Map<number, Bytes>();
		for (const e = new Reader(r.part(2)); e.left;) ext.set(e.num(2), e.part(2));
		const versions = ext.get(43) ? new Reader(ext.get(43)!.subarray(1)) : undefined;
		let v13 = false;
		while (versions?.left) v13 = versions.num(2) === 0x304 || v13;
		if (!v13 || !aes) throw new Error("tls: the client has no TLS 1.3 with AES-128");
		let name: string | undefined;
		if (ext.has(0)) {
			const s = new Reader(new Reader(ext.get(0)!).part(2));
			if (s.num(1) === 0) name = new TextDecoder().decode(s.part(2)).toLowerCase();
		}
		const shares = new Map<number, Bytes>();
		if (ext.has(51)) for (const s = new Reader(new Reader(ext.get(51)!).part(2)); s.left;) shares.set(s.num(2), s.part(2));
		const group = shares.has(0x1d) ? 0x1d : shares.has(0x17) ? 0x17 : 0;
		if (!group) throw new Error("tls: no key share on X25519 or P-256");
		let http11 = false;
		if (ext.has(16)) for (const p = new Reader(new Reader(ext.get(16)!).part(2)); p.left;) http11 = new TextDecoder().decode(p.part(1)) === "http/1.1" || http11;

		const algorithm = group === 0x1d ? { name: "X25519" } : { name: "ECDH", namedCurve: "P-256" };
		const [id, pair, theirs] = await Promise.all([this.#ev.identity(name), subtle.generateKey(algorithm, false, ["deriveBits"]) as Promise<CryptoKeyPair>, subtle.importKey("raw", shares.get(group)!, algorithm, false, [])]);
		const shared = new Uint8Array(await subtle.deriveBits({ name: algorithm.name, public: theirs }, pair.privateKey, 256));
		const ours = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));

		const message = (type: number, ...parts: (Uint8Array | number[])[]) => {
			const b = join(...parts), all = join([type], u24(b.length), b);
			this.#transcript = join(this.#transcript, all);
			return all;
		};
		this.#transcript = m;
		const exts = join(u16(43), u16(2), [3, 4], u16(51), u16(4 + ours.length), u16(group), u16(ours.length), ours);
		const hello = message(2, [3, 3], crypto.getRandomValues(new Uint8Array(32)), [session.length], session, [0x13, 1, 0], u16(exts.length), exts);
		this.#ev.send(join([22, 3, 3], u16(hello.length), hello, [20, 3, 3, 0, 1, 1]));

		const empty = await hash(NONE), early = await hmac(ZERO, ZERO);
		const handshake = await hmac(await expand(early, "derived", empty, 32), shared), t1 = await hash(this.#transcript);
		const client = await Keys.from(await expand(handshake, "c hs traffic", t1, 32)), server = await Keys.from(await expand(handshake, "s hs traffic", t1, 32));
		const alpn = http11 ? join(u16(16), u16(11), u16(9), [8], enc.encode("http/1.1")) : NONE;
		const flight = [message(8, u16(alpn.length), alpn), message(11, [0], u24(id.cert.length + 5), u24(id.cert.length), id.cert, [0, 0])];
		const signature = await sign(id.key, join(new Uint8Array(64).fill(32), enc.encode("TLS 1.3, server CertificateVerify"), [0], await hash(this.#transcript)));
		flight.push(message(15, [4, 3], u16(signature.length), signature));
		flight.push(message(20, await server.finished(await hash(this.#transcript))));
		this.#ev.send(await server.seal(22, join(...flight)));

		const t2 = await hash(this.#transcript), master = await hmac(await expand(handshake, "derived", empty, 32), ZERO);
		this.#write = await Keys.from(await expand(master, "s ap traffic", t2, 32));
		this.#early = { read: await Keys.from(await expand(master, "c ap traffic", t2, 32)), finished: await client.finished(t2) };
		this.#read = client;
		this.#state = "finished";
	}
}
