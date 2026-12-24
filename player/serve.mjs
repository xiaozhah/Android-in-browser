// The player's development server: the built page, the system image with ranges, and the bake page's saves.
//   node player/serve.mjs --site DIR --image FILE.erofs --map image.json --phones DIR [--port 8742] [--wisp wisp.mjs]
// --public, for a tunnel: only what a site would serve; nothing can be saved, and the baked files are not to be read.
// --log FILE: what the page tells of itself (src/report.ts), at most 8 MB.
// --wisp (wasmdroid's local/wisp.mjs) also carries the phone's internet, at ws://localhost:PORT/wisp/ for this page only.
import { createServer } from "node:http";
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";

const { values: o } = parseArgs({ options: { site: { type: "string" }, image: { type: "string" }, map: { type: "string" }, phones: { type: "string" }, port: { type: "string", default: "8742" }, wisp: { type: "string" }, delay: { type: "string", default: "0" }, public: { type: "boolean", default: false }, log: { type: "string" } } });
if (o.public && o.wisp) throw new Error("--public is without --wisp: anyone could use this computer's internet");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".wasm": "application/wasm", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const inside = (dir, path) => {
	const f = normalize(join(dir, path));
	return f.startsWith(normalize(dir) + sep) ? f : null;
};

const server = createServer(async (req, res) => {
	// again.html (src/main.ts) is there to be without them.
	const alone = !req.url.startsWith("/again.html");
	res.setHeader("Cross-Origin-Opener-Policy", alone ? "same-origin" : "unsafe-none");
	res.setHeader("Cross-Origin-Embedder-Policy", alone ? "require-corp" : "unsafe-none");
	res.setHeader("Cache-Control", "no-store");
	const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
	const end = (code, text = "") => { res.statusCode = code; res.end(text); };
	const send = async (file, from = 0, to = statSync(file).size) => {
		res.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
		res.setHeader("Content-Length", to - from);
		if (req.method === "HEAD") return res.end();
		if (+o.delay) await new Promise((r) => setTimeout(r, +o.delay));
		await pipeline(createReadStream(file, { start: from, end: Math.max(from, to - 1) }), res);
	};
	if (o.log && path === "/log" && req.method === "POST") {
		let text = "";
		for await (const b of req) if ((text += b).length > 2000) return end(413);
		if (!existsSync(o.log) || statSync(o.log).size < 8e6) appendFileSync(o.log, `${new Date().toISOString().slice(11, 23)} ${text.replace(/[^\x20-\x7e]/g, "")}\n`);
		return end(204);
	}
	if (o.public && ((req.method !== "GET" && req.method !== "HEAD") || /^\/(save\/|image\.)/.test(path))) return end(404, "not found");
	try {
		const saved = /^\/save\/([\w-]+)\/([\w.-]+)$/.exec(path);
		if (saved && req.method === "POST") {
			if (req.headers.origin !== `http://${req.headers.host}`) return end(403);
			const dir = join(o.phones, saved[1]);
			mkdirSync(dir, { recursive: true });
			await pipeline(req, createWriteStream(join(dir, saved[2]), { flags: req.url.endsWith("?more") ? "a" : "w" }));
			return end(200);
		}
		if (saved) return await send(join(o.phones, saved[1], saved[2]));
		if (path === "/image.json") return await send(o.map);
		if (path === "/image.erofs") {
			const size = statSync(o.image).size, r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
			res.setHeader("Accept-Ranges", "bytes");
			res.setHeader("ETag", `"${size}"`);
			if (!r) return await send(o.image);
			const from = +r[1], to = Math.min(size, r[2] ? +r[2] + 1 : size);
			res.statusCode = 206;
			res.setHeader("Content-Range", `bytes ${from}-${to - 1}/${size}`);
			return await send(o.image, from, to);
		}
		// A part of the system image, as api/image.mjs serves it, and a phone's files, as pack.mjs cut them.
		const part = /^\/image\/(\d+)-(\d+)$/.exec(path);
		if (part) {
			res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
			return await send(o.image, +part[1], +part[2]);
		}
		const phone = /^\/phones\/([\w-]+)\/(.+)$/.exec(path);
		// As published: a phone's pieces never change under its name, so a phone packed again needs a new one.
		if (phone && !path.endsWith(".json")) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
		const file = phone ? inside(join(o.phones, phone[1], "web"), phone[2]) : inside(o.site, path === "/" ? "/index.html" : path);
		if (phone && !file?.endsWith(".json")) {
			// A tunnel would unpack it: src/unpack.ts.
			res.setHeader(o.public ? "X-Packed" : "Content-Encoding", o.public ? "brotli" : "br");
		}
		if (!file || !existsSync(file) || statSync(file).isDirectory()) {
			res.removeHeader("Content-Encoding");
			return end(404, "not found");
		}
		return await send(file);
	} catch (e) {
		if (!res.headersSent) end(500, String(e));
		else res.destroy();
	}
});
if (o.wisp) {
	const { acceptWisp } = await import(pathToFileURL(resolve(o.wisp)).href);
	const own = [`localhost:${o.port}`, `127.0.0.1:${o.port}`];
	server.on("upgrade", (req, socket, head) => {
		if (req.url === "/wisp/" && own.includes(req.headers.host) && own.some((h) => req.headers.origin === `http://${h}`)) acceptWisp(req, socket, head);
		else socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
	});
}
server.listen(+o.port, "127.0.0.1", () => console.log(`http://localhost:${o.port}/`));
