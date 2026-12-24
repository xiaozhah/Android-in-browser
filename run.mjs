// Fetches wasmdroid at a fixed commit (once), then starts its local server, which downloads Android 17 and checks it.
//   node run.mjs [--download-only]
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url)), DIR = path.join(ROOT, "wasmdroid/src");
const WASMDROID = "https://github.com/Aditya1404Sal/wasmdroid", COMMIT = "cb84f836a6aa4647821c940618254232b72905fe";

function git(...args) {
  const r = spawnSync("git", args, { stdio: "inherit" });
  if (r.error || r.status) throw new Error(`git ${args[0]} failed`);
}

if (!existsSync(DIR)) {
  git("clone", "--no-checkout", WASMDROID, DIR);
  git("-C", DIR, "checkout", "--detach", COMMIT);
}
if (!process.argv.includes("--download-only")) {
  console.log("The first run downloads about 1.3 GB. Then open http://127.0.0.1:8497/?sound=0");
  const child = spawn(process.execPath, [path.join(DIR, "local/run.mjs"), "--relay-log", path.join(ROOT, "wasmdroid/relay.log")], { stdio: "inherit" });
  child.on("exit", (code) => { process.exitCode = code ?? 0; });
}
