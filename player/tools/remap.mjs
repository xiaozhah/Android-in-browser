// The released system image has its chunks in the order a start reads them. The page that goes with it carries the map
// back; this takes it out:   node player/tools/remap.mjs SITE_DIR > image.remap.json
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
const dir = join(process.argv[2], "assets");
for (const f of readdirSync(dir).filter((f) => /^android-.*\.js$/.test(f))) {
	const t = readFileSync(join(dir, f), "utf8");
	const map = /remap:\{chunkSize:([\de]+),served:\[([\de,]+)\]\}/.exec(t), sha = /size:(\d+),sha256:`[0-9a-f]{64}`,imageSha256:`([0-9a-f]{64})`/.exec(t);
	if (!map || !sha) continue;
	process.stdout.write(JSON.stringify({ size: +sha[1], sha256: sha[2], remap: { chunkSize: +map[1], served: map[2].split(",").map(Number) } }));
	process.exit(0);
}
throw new Error(`no chunk map in ${dir}`);
