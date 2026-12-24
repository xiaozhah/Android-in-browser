// The kernel's worker: the SDK's (js/web/web-worker-entry.ts) with the player's disks.
import { serveKernel } from "../../js/core/worker-serve.ts";
import type { ToWorker } from "../../js/core/worker-protocol.ts";
import { spawnWebCpu, webCpuBlock } from "../../js/web/cpu.ts";
import { playerDevices } from "./devices.ts";
import { spawnSampler } from "./sampler.ts";

const scope = globalThis as unknown as {
	postMessage(msg: unknown, transfer: Transferable[]): void;
	addEventListener(type: "message", fn: (e: MessageEvent<ToWorker>) => void): void;
};
serveKernel({
	post: (msg, transfer) => scope.postMessage(msg, transfer ?? []),
	listen: (handler) => scope.addEventListener("message", (e) => handler(e.data)),
}, { devices: playerDevices, spawnSampler, spawnCpu: spawnWebCpu, whyNoCpus: () => webCpuBlock() });
