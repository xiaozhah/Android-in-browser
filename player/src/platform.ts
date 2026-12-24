// createKernel()'s platform for the player: the SDK's browser one with the player's worker and disks.
import type { Platform } from "../../js/core/instance.ts";
import type { WorkerEndpoint } from "../../js/core/worker-protocol.ts";
import { webPlatform } from "../../js/web/platform.ts";
import { playerDevices } from "./devices.ts";

export function playerPlatform(kernel: URL, gl: URL): Platform {
	return { ...webPlatform(kernel, { module: gl }), devices: playerDevices, spawnWorker };
}

function spawnWorker(): WorkerEndpoint {
	const w = new Worker(new URL("./kernel-worker.ts", import.meta.url), { type: "module", name: "kernel" });
	return {
		post: (msg, transfer) => w.postMessage(msg, transfer ?? []),
		listen(h) {
			w.addEventListener("message", (e) => h.message(e.data));
			w.addEventListener("messageerror", () => h.error(new Error("a message from the kernel's worker could not be read")));
			w.addEventListener("error", (e) => {
				e.preventDefault();
				h.error(new Error(e.message || "the kernel's worker did not start"));
			});
		},
		terminate: () => w.terminate(),
	};
}
