// Turns what the bake page saved into the files a phone starts from.
//   node player/pack.mjs PHONE_DIR --map image.json [--image FILE.erofs] [--quality 11] [--soon 128]
// Reads data.kwsparse, swap.kwsparse, machine.kwsnap, phone.json and, if there, shaders.json and trace.json (per disk, the
// chunks read by a start and then by the first apps opened, in order, and how many of them are the start's); writes web/: start.json (all the page must know before it starts) and the machine and the disks cut into
// numbered pieces (swap/0, swap/1, ...). Every piece is compressed with Brotli on its own and served with
// "Content-Encoding: br", so the browser itself unpacks it. Of the system image only the chunks in the trace are
// written; api/image.mjs passes on the rest from the published file.
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { promisify, parseArgs } from "node:util";
import { brotliCompress, constants } from "node:zlib";

/** A piece of a disk, one of the machine, and a disk's chunk: a page, as pages that are read together lie anywhere. */
const PIECE = 512 << 10, PART = 4 << 20, CHUNK = 4096, PER = PIECE / CHUNK;
/** The chunk in which the published system image is read. */
const BLOCK = 65536;
const { values: o, positionals: [dir] } = parseArgs({ allowPositionals: true, options: { map: { type: "string" }, image: { type: "string" }, quality: { type: "string", default: "11" }, soon: { type: "string", default: "128" } } });
/** At most this many pieces are fetched after a start for the first use: a visitor may pay for them. */
const SOON = +o.soon;
const at = (f) => join(dir, f);
const b64 = (list) => Buffer.from(Uint32Array.from(list).buffer).toString("base64");
const MB = (n) => `${(n / 1e6).toFixed(1)} MB`;
const phone = JSON.parse(readFileSync(at("phone.json"), "utf8"));
const trace = existsSync(at("trace.json")) ? JSON.parse(readFileSync(at("trace.json"), "utf8")) : {};
rmSync(at("web"), { recursive: true, force: true });

/** Writes NAME/0, NAME/1, ...: `count` pieces, piece(i) giving one. Resolves to their sizes. */
async function put(name, count, piece) {
	mkdirSync(at(`web/${name}`), { recursive: true });
	const sizes = [], next = Array(count).keys();
	const run = async () => {
		for (const i of next) {
			const raw = piece(i);
			const small = await promisify(brotliCompress)(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: +o.quality, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
			writeFileSync(at(`web/${name}/${i}`), small);
			sizes[i] = small.length;
		}
	};
	await Promise.all(Array.from({ length: Math.max(1, Math.min(4, availableParallelism() - 2)) }, run));
	return sizes;
}
const sum = (a) => a.reduce((x, y) => x + y, 0);

/** The chunks of `ids` as a pack, those in the trace first; read(id) gives a chunk's bytes. */
async function pack(name, size, ids, read) {
	const { chunks = [], start: n = 0 } = trace[name] ?? {}, first = chunks.filter((c) => ids.has(c)), early = new Set(first);
	const order = [...first, ...[...ids].filter((c) => !early.has(c)).sort((a, b) => a - b)];
	const sizes = await put(name, Math.ceil(order.length / PER), (i) => Buffer.concat(order.slice(i * PER, (i + 1) * PER).map(read)));
	const at = chunks.slice(0, n).filter((c) => ids.has(c)).length, ahead = Math.ceil(at / PER);
	console.log(`${name}: ${MB(order.length * CHUNK)} in ${MB(sum(sizes))}, read at a start ${MB(at * CHUNK)} in ${MB(sum(sizes.slice(0, ahead)))}`);
	// What was swapped out belongs to programs that run: a key press must not wait for the network, so all of it comes early.
	const used = name === "swap" ? sizes.length : Math.ceil(first.length / PER);
	return { name, size, ids: b64(order), per: PER, chunk: CHUNK, ahead, soon: Math.min(used, ahead + SOON), used };
}

/** A kwsparse image (js/core/kwsparse.ts) as chunks. */
function sparse(file) {
	const b = readFileSync(file);
	if (b.toString("latin1", 0, 8) !== "KWSPARS1") throw new Error(`${file} is not a kwsparse image`);
	const size = Number(b.readBigUInt64LE(8)), blockSize = b.readUInt32LE(16), count = b.readUInt32LE(20), data = 24 + 8 * count;
	const chunks = new Map();
	for (let i = 0; i < count; i++) {
		const block = Number(b.readBigUInt64LE(24 + 8 * i)), c = Math.floor((block * blockSize) / CHUNK);
		let list = chunks.get(c);
		if (!list) chunks.set(c, (list = []));
		list.push([(block * blockSize) % CHUNK, data + i * blockSize]);
	}
	const read = (c) => {
		const out = Buffer.alloc(CHUNK);
		for (const [to, from] of chunks.get(c)) b.copy(out, to, from, from + blockSize);
		return out;
	};
	return { size, ids: new Set(chunks.keys()), read };
}

const start = { ...phone, disks: [] };
for (const name of ["data", "swap"]) {
	const s = sparse(at(`${name}.kwsparse`));
	start.disks.push(await pack(name, s.size, s.ids, s.read));
}

// The published image has the guest's chunks of remap.chunkSize in another order: `order` is theirs in the file.
const { size, remap } = JSON.parse(readFileSync(o.map, "utf8")), big = remap.chunkSize / BLOCK, order = [];
remap.served.forEach((s, g) => (order[s] = g));
start.system = { name: "image", size, ids: b64(order.flatMap((g) => Array.from({ length: big }, (_, k) => g * big + k))), per: big, chunk: BLOCK };
if (o.image && trace.image) {
	const fd = openSync(o.image, "r");
	start.warm = await pack("image", size, new Set(trace.image.chunks), (c) => {
		const out = Buffer.alloc(CHUNK);
		readSync(fd, out, 0, CHUNK, remap.served[Math.floor((c * CHUNK) / remap.chunkSize)] * remap.chunkSize + ((c * CHUNK) % remap.chunkSize));
		return out;
	});
	closeSync(fd);
}

const machine = readFileSync(at("machine.kwsnap"));
const sizes = await put("machine", Math.ceil(machine.length / PART), (i) => machine.subarray(i * PART, (i + 1) * PART));
start.machine = { sizes };
console.log(`machine: ${MB(machine.length)} in ${MB(sum(sizes))}`);
// The kernel it was made with: no other goes on with this machine, so it stays with it when the player gets a newer one.
if (existsSync(at("unkernel.wasm"))) {
	await put("kernel", 1, () => readFileSync(at("unkernel.wasm")));
	start.kernel = "kernel/0";
}
// The usual shaders, which the page compiles while it loads (src/shaders.ts).
if (existsSync(at("shaders.json"))) copyFileSync(at("shaders.json"), at("web/shaders.json"));
writeFileSync(at("web/start.json"), JSON.stringify(start));
