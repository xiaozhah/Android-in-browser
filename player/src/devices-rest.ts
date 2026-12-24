// The small things: a screen that stays on, light and dark.
import type { WorkerKernel } from "../../js/core/worker-host.ts";
import { shell } from "./phone.ts";

/** Keeps this device's screen on while an app in Android keeps its own on, as a video does. (The iPhone app always does.) */
export function screenOn(log: (l: string) => void): (wanted: boolean) => void {
	let wanted = false, lock: WakeLockSentinel | undefined;
	const set = async () => {
		if (!wanted || document.hidden) {
			await lock?.release();
			lock = undefined;
		} else if (!lock || lock.released) lock = await navigator.wakeLock?.request("screen");
	};
	const go = () => void set().catch((e) => log(`screen: ${e}`));
	// The browser takes it back when the page is left.
	document.addEventListener("visibilitychange", go);
	return (w) => {
		if (w === wanted) return;
		wanted = w;
		go();
	};
}

/** Android turns dark or light when this device does; what was set in Android's settings since stays until then. */
export function darkMode(vm: WorkerKernel): void {
	const dark = matchMedia("(prefers-color-scheme: dark)");
	const set = async () => {
		const now = dark.matches ? "yes" : "no";
		// Kept in Android, which can be a new phone while this page is an old one.
		await shell(vm, `[ "$(getprop persist.page.dark)" = ${now} ] || { cmd uimode night ${now}; setprop persist.page.dark ${now}; }`);
	};
	dark.addEventListener("change", () => void set());
	void set();
}
