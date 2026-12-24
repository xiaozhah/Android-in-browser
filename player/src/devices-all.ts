// Gives Android the devices of the one it runs on. A device is asked for when an app in Android starts to use it, and
// stopped when no app does. The microphone goes another way: it is Android's sound card (main.ts, soundIn).
import type { WorkerKernel } from "../../js/core/worker-host.ts";
import { fromApp, tellApp, type Source } from "./devices-app.ts";
import { filesButton, shared } from "./devices-files.ts";
import { startGuest, type Guest } from "./devices-guest.ts";
import { webMotion } from "./devices-motion.ts";
import { webPlace } from "./devices-place.ts";
import { darkMode, screenOn } from "./devices-rest.ts";
import { watch } from "./devices-watch.ts";
import { shell } from "./phone.ts";

type Values = Array<number | null>;

export async function connectDevices(vm: WorkerKernel, log: (l: string) => void): Promise<void> {
	battery(vm);
	const helper = guest(vm, log), front = filesButton(vm, log);
	const words = (v: Values, digits: number) => v.map((x) => x === null || !Number.isFinite(x) ? "-" : x.toFixed(digits)).join(" ");
	// Until the sensors answer, or where there are none, the phone lies flat.
	let flat: ReturnType<typeof setInterval> | undefined, moving = false;
	const motion = device(tellApp ? fromApp("motion") : webMotion(log), (v) => {
		moving = true;
		helper.send(`motion ${words(v, 4)}`);
	});
	// A device that lies still tells its place once, perhaps before the program runs; a GPS tells it every second.
	let here: Values | undefined, tick: ReturnType<typeof setInterval> | undefined;
	const tell = () => here && helper.send(`location ${words(here, 7)}`);
	const place = device(tellApp ? fromApp("location") : webPlace(log), (v) => {
		here = v;
		tell();
	});
	const awake = tellApp ? () => {} : screenOn(log);
	darkMode(vm);
	// Android has no GPS of its own, and an app that asks for one that is not there gets an error, not a wait.
	void shell(vm, ["gps", "network"].map((p) => `cmd location providers add-test-provider ${p} --supportsAltitude --supportsSpeed --supportsBearing; cmd location providers set-test-provider-enabled ${p} true`).join("; ")).then((r) => r && log(`devices: ${r}`));
	watch(vm, front, (u) => {
		log(`devices: ${JSON.stringify(u)}`);
		awake(u.awake);
		helper.need(u.motion || u.location);
		if (!u.motion) {
			clearInterval(flat);
			flat = undefined;
			moving = false;
		} else flat ??= setInterval(() => moving || helper.send("motion 0 0 9.8066 0 0 0 0 30 -35"), 100);
		motion(u.motion);
		place(u.location);
		clearInterval(tick);
		if (u.location) tick = setInterval(tell, 1000);
		else here = undefined;
	}, shared(vm, log));
	// What is copied for Android, with a keyboard's Cmd+V.
	addEventListener("paste", (e) => {
		const text = e.clipboardData?.getData("text/plain");
		if (!text) return;
		e.preventDefault();
		void helper.once(`clip ${btoa(String.fromCharCode(...new TextEncoder().encode(text)))}`).then(() => shell(vm, "input keyevent 279"));
	});
}

/** The program in Android: started when it is needed, and ended a while after. */
function guest(vm: WorkerKernel, log: (l: string) => void) {
	let run: Promise<Guest> | undefined, now: Guest | undefined, needed = false, end: ReturnType<typeof setTimeout> | undefined;
	const start = () => {
		clearTimeout(end);
		run ??= startGuest(vm, (kind, w) => log(`devices: ${kind} ${w.join(" ")}`)).then((g) => {
			now = g;
			void g.ended.then(() => { run = now = undefined; });
			return g;
		});
		run.catch(() => { run = undefined; });
		return run;
	};
	const rest = () => {
		clearTimeout(end);
		if (!needed) end = setTimeout(() => now?.stop(), 10000);
	};
	return {
		need(yes: boolean) {
			needed = yes;
			if (yes) void start().catch((e) => log(`devices: ${e}`));
			else rest();
		},
		/** For values that are of no use later: dropped until the program runs. */
		send: (line: string) => now?.send(line),
		async once(line: string) {
			(await start()).send(line);
			rest();
		},
	};
}

/** One device, on while it is wanted and the page is seen. */
function device(source: Source | undefined, hear: (v: Values) => void): (wanted: boolean) => void {
	let wanted = false, on = false;
	const set = () => {
		const now = wanted && !document.hidden;
		if (!source || now === on) return;
		on = now;
		if (on) source.start(hear);
		else source.stop();
	};
	document.addEventListener("visibilitychange", set);
	return (w) => {
		wanted = w;
		set();
	};
}

/** Android's battery is the iPhone's; Safari does not tell, so there it stays full. */
function battery(vm: WorkerKernel): void {
	let last = "for s in 'present 1' 'status 5' 'level 100'; do dumpsys battery set $s; done";
	void shell(vm, last);
	if (tellApp) fromApp("battery").start(([level, state]) => {
		if (level == null || level < 0) return;
		// UIDevice.BatteryState: 1 unplugged, 2 charging, 3 full. BatteryManager's status: 2 charging, 3 discharging, 5 full.
		const status = state === 2 ? 2 : state === 3 ? 5 : 3;
		const now = `dumpsys battery set level ${Math.round(level * 100)}; dumpsys battery set status ${status}; dumpsys battery set usb ${status === 3 ? 0 : 1}`;
		if (now !== last) void shell(vm, last = now);
	});
}
