// Builds the player's page: takes the TypeScript of the pinned unkernel checkout and of player/src, drops the types with
// Node's own stripper and writes plain browser modules. No packages needed.
//   node player/build.mjs --unkernel DIR --kernel unkernel.wasm --virgl DIR --out DIR
import { stripTypeScriptTypes } from "node:module";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: o } = parseArgs({ options: { unkernel: { type: "string" }, kernel: { type: "string" }, virgl: { type: "string" }, out: { type: "string" } } });
const root = resolve(o.unkernel), out = resolve(o.out), here = join(import.meta.dirname, "src");
// player/src appears as unkernel/player/src, so its relative imports work the same in both places.
const real = (f) => f.startsWith(join(root, "player/src")) ? join(here, relative(join(root, "player/src"), f)) : f;
const done = new Set();
const SPEC = /(\bfrom\s*|\bimport\s*\(?\s*|new URL\(\s*)(["'])(\.[^"'\n]*?)\.ts\2/g;

function add(file) {
	if (done.has(file) || !existsSync(real(file)) || statSync(real(file)).isDirectory()) return;
	done.add(file);
	const code = stripTypeScriptTypes(readFileSync(real(file), "utf8"));
	for (const m of code.matchAll(SPEC)) add(resolve(dirname(file), `${m[3]}.ts`));
	const to = join(out, relative(root, file)).replace(/\.ts$/, ".js");
	mkdirSync(dirname(to), { recursive: true });
	writeFileSync(to, code.replace(SPEC, "$1$2$3.js$2"));
}
process.removeAllListeners("warning");
for (const f of ["main.ts", "bake.ts"]) add(join(root, "player/src", f));
const page = join(out, "player/src");
copyFileSync(join(here, "bake.html"), join(page, "bake.html"));
// The browser learns of every module at once instead of one import after another.
const main = new Set(), worker = new Set();
const walk = (file, to) => {
	if (to.has(file) || main.has(file)) return;
	to.add(file);
	const code = readFileSync(join(out, relative(root, file)).replace(/\.ts$/, ".js"), "utf8");
	for (const m of code.matchAll(/\bfrom\s*["'](\.[^"'\n]*?)\.js["']/g)) walk(resolve(dirname(file), `${m[1]}.ts`), to);
};
walk(join(root, "player/src/main.ts"), main);
walk(join(root, "player/src/kernel-worker.ts"), worker);
const links = [...main, ...worker].map((f) => `<link rel="modulepreload" href="/${relative(root, f).replace(/\.ts$/, ".js")}">`);
writeFileSync(join(out, "index.html"), readFileSync(join(here, "index.html"), "utf8").replace("<!-- modules -->", links.join("\n")));
cpSync(join(import.meta.dirname, "site"), out, { recursive: true });
copyFileSync(o.kernel, join(page, "unkernel.wasm"));
cpSync(o.virgl, join(page, "virgl"), { recursive: true });
console.log(`${done.size} modules in ${out}`);
