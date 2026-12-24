// The published page: resumes the phone made by bake.ts. Only the machine's state is loaded before the start; the
// system, Android's own memory and its files come from packs, piece by piece, when Android reads them. From then on the
// phone lives on this device (saved.ts), and the next start goes on where it was.
import { fetchKept, forgetOthers } from "./local.ts";
import { decodeSnapshotStream, release } from "../../js/core/snapshot.ts";
import { checkJspi } from "../../js/core/support.ts";
import { createAudioOut } from "../../js/web/audio.ts";
import { createAudioIn } from "../../js/web/audio-in.ts";
import type { WorkerKernel } from "../../js/core/worker-host.ts";
import { NETWORK_RENEW, SCANOUT_WAKE } from "../../web/src/android-manifest.ts";
import { connectDevices } from "./devices-all.ts";
import { mjpegCamera } from "./devices-camera.ts";
import { install, useBrowser } from "./direct.ts";
import { app, appPort } from "./native.ts";
import { claim, find, forget, read, Saver } from "./saved.ts";
import type { PackIndex } from "./pack.ts";
import { warmPrograms, watchPrograms } from "./shaders.ts";
import { shell, show, startPhone, touch, type Screen } from "./phone.ts";
import { failed, opened, Plain, progress, text, tint } from "./splash.ts";
import { unpacked } from "./unpack.ts";
import { askSite, drew, fresh, report } from "./report.ts";

interface Start {
	screen: Screen;
	memoryMiB: number;
	cpus: number;
	/** The system image's SHA-256, which the snapshot recorded. */
	image: string;
	disks: PackIndex[];
	system: PackIndex;
	/** The part of the system image that a start reads. */
	warm?: PackIndex;
	/** The compressed size of each piece of the machine's memory and state. */
	machine: { sizes: number[] };
	/** Its own kernel, beside it: a saved machine only goes on with the very kernel it was made with. Without one, the player's. */
	kernel?: string;
}

const q = new URLSearchParams(location.search);
let phone = q.get("phone") ?? document.querySelector<HTMLMetaElement>("meta[name=phone]")!.content;
const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
const canvas = $<HTMLCanvasElement>("canvas");
const t0 = performance.now(), times: Record<string, number> = {};
const mark = (k: string) => { if (!(k in times)) report(k);
	times[k] ??= Math.round(performance.now() - t0);
};
const lines: string[] = [];
/** ?record, for record(): the programs the renderer links, all of them. */
const programs = q.has("record") ? watchPrograms() : undefined;

// ?wisp=wss://... sets the relay for what the browser's own connection cannot reach, and is remembered; ?wisp= forgets it. A link from
// someone else must not choose it unnoticed, so a new one is asked about.
const asked = q.get("wisp");
if (asked !== null && (asked === "" || asked === localStorage.getItem("wisp") || confirm(text.wisp(asked))))
	localStorage.setItem("wisp", asked);
let saver: Saver | undefined;
const wisp = localStorage.getItem("wisp") ?? "";

/**
 * The screen this page has: on an iPhone held upright every pixel of the page, else the one the phone was made with.
 * Android is told of it as of another monitor (the display size at the restore), and lays itself out anew.
 */
function own(made: Screen): Screen {
	if (q.has("made") || !/iPhone/.test(navigator.userAgent) || innerWidth > innerHeight) return made;
	const k = devicePixelRatio, even = (n: number) => Math.round((n * k) / 2) * 2;
	return { width: even(innerWidth), height: even(innerHeight), dpi: made.dpi, hz: made.hz };
}

/** The canvas as large as the window allows; a small difference in shape is stretched away. */
function fit(s: Screen): void {
	const place = () => {
		const w = innerWidth, h = innerHeight, k = Math.min(w / s.width, h / s.height);
		let cw = s.width * k, ch = s.height * k;
		if (cw / w > 0.95 && ch / h > 0.95) [cw, ch] = [w, h];
		canvas.style.width = `${cw}px`;
		canvas.style.height = `${ch}px`;
	};
	place();
	addEventListener("resize", place);
}

/** The files url/0, url/1, ... as one stream, six fetched at a time; got(i) as piece i has come. */
function pieces(url: string, count: number, got: (i: number) => void): ReadableStream<Uint8Array> {
	const queue: Promise<Uint8Array>[] = [];
	let next = 0;
	const get = async (i: number) => {
		for (let tries = 0; ; tries++) {
			try {
				const r = await fetchKept(`${url}/${i}`);
				if (!r.ok) throw new Error(`${url}/${i}: HTTP ${r.status}`);
				const b = await unpacked(r);
				got(i);
				return b;
			} catch (e) {
				if (tries >= 6) throw e;
				await new Promise((done) => setTimeout(done, 300 * 2 ** tries));
			}
		}
	};
	return new ReadableStream({
		async pull(c) {
			while (queue.length < 6 && next < count) {
				const p = get(next++);
				p.catch(() => {});
				queue.push(p);
			}
			const b = await queue.shift();
			if (b) c.enqueue(b);
			else c.close();
		},
	}, { highWaterMark: 0 });
}

/**
 * Starts over in a new process: Safari reloads in the same one, which keeps the gigabyte of the phone before for a
 * while. again.html leads back here, and as it is not isolated like this page, it cannot share the process.
 */
function again(): Promise<never> {
	location.replace(`/again.html${location.search}`);
	return new Promise(() => {});
}

/** Set while the phone here is to be emptied at the next start: its files are still open when Android asks for it. */
const WIPE = "wipe";
/** Set over a restart that Android asked for. */
const OFF = "off";

/** Android switched itself off or restarted: the phone starts again as it was saved, or as new after a factory reset. */
function ended(): void {
	const reset = lines.slice(-300).some((l) => /reboot: .*recovery/i.test(l));
	report("ended", { reset });
	if (reset) localStorage.setItem(WIPE, "1");
	sessionStorage.setItem(OFF, "1");
	void Promise.race([saver?.settled(), new Promise((r) => setTimeout(r, 8000))]).then(again);
}

async function start(): Promise<WorkerKernel> {
	if ((performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload") await again();
	const jspi = await checkJspi();
	if (!jspi.ok || !crossOriginIsolated)
		throw new Plain(text.unsupported);
	// ?phone=NAME tries another published phone, beside the one that is kept here.
	const mine = !fresh && !q.has("phone") && await claim();
	// Only two things empty the phone: Android's own factory reset, and ?reset, which the iPhone app's settings open, after a question.
	if (mine && (localStorage.getItem(WIPE) || q.has("reset") && confirm(text.erase))) {
		await forget().catch(() => {});
		localStorage.removeItem(WIPE);
	}
	if (q.has("reset")) history.replaceState(null, "", location.pathname);
	const old = mine ? await find() : undefined;
	if (old) phone = old.saved.phone;
	report("phone", { mine, saved: old?.saved, bytes: old?.file.size });
	const base = new URL(`/phones/${phone}/`, location.href).href;
	if (!programs) void warmPrograms(`${base}shaders.json`).then((r) => r && mark("shaders"));
	const index = await fetch(`${base}start.json`);
	if (index.status === 404 && old) throw new Plain(text.outdated);
	if (!index.ok) throw new Error(`${base}start.json: HTTP ${index.status}`);
	const s: Start = await index.json();
	const screen = own(s.screen);
	fit(screen);
	mark("index");
	const { sizes } = s.machine, all = sizes.reduce((a, b) => a + b);
	const load = () => {
		if (old) {
			progress(0, text.opening);
			return decodeSnapshotStream(read(old.file, old.saved), { adopt: true, onBytes: (n) => progress(n / old.file.size, text.opening) });
		}
		let done = 0;
		return decodeSnapshotStream(pieces(`${base}machine`, sizes.length, (i) => {
			done += sizes[i]!;
			progress(done / all, text.loading(Math.round(done / 1e6), Math.round(all / 1e6)));
		}), { adopt: true });
	};
	const restore = await load().catch((e) => {
		if (!/memory/i.test(String(e)) || Date.now() - Number(sessionStorage.getItem("again")) < 10000) throw e;
		report("again", String(e));
		sessionStorage.setItem("again", String(Date.now()));
		return again();
	});
	mark("machine");
	void forgetOthers(base).catch(() => {});
	progress(1, text.starting);
	const pack = (index: PackIndex) => ({ kind: "pack", url: `${base}${index.name}`, index });
	const vm = await startPhone({
		...s, kernel: s.kernel ? new URL(s.kernel, base) : new URL("unkernel.wasm", import.meta.url), gl: new URL("virgl/virgl.mjs", import.meta.url), screen, restore,
		distro: { kind: "image", url: new URL("/image", location.href).href, index: s.system, warm: s.warm && pack(s.warm), sha256: s.image }, disks: s.disks.map((d) => ({ ...pack(d), keep: mine, gen: old?.saved.disks[d.name] })), log: (l) => void lines.push(l),
		// Heard from the first touch on; a developer's own server stays silent.
		sound: (restore.devices as { sound?: unknown }).sound !== undefined && createAudioOut({ holdSeconds: 0, muted: location.hostname === "localhost" }),
		// Asked for when an app starts to record.
		soundIn: (restore.devices as { soundIn?: unknown }).soundIn !== undefined && createAudioIn({ log: (l: string) => void lines.push(l) }),
		camera: (restore.devices as { camera?: unknown }).camera !== undefined && mjpegCamera((l) => void lines.push(l)), wisp: "", profile: q.has("profile"), jit: Number(q.get("jit")) || undefined,
	});
	release(restore.gpu);
	release(restore.adopt?.low);
	mark("running");
	void vm.exited.then((r) => { if (r.kind === "halt") ended(); });
	show(vm, canvas, screen, () => {
		drew();
		mark("picture");
		opened();
		tint(canvas);
	});
	touch(vm, canvas);
	// Android draws one new picture, then learns the time and place. Over a slow connection it may read its files for long
	// before it answers; nothing of this may keep the phone from being saved.
	void (async () => {
		const sh = (script: string) => shell(vm, script).catch((e) => {
			lines.push(String(e));
			report("no answer", [script.slice(0, 40), String(e)]);
		});
		await sh(SCANOUT_WAKE);
		mark("answers");
		// It was saved with the power menu open.
		if (sessionStorage.getItem(OFF)) await sh("am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS; cmd statusbar collapse");
		sessionStorage.removeItem(OFF);
		await sh(MEMORY);
		// The phone was saved in GMT; its visitor expects their own time.
		const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		// And its time: Android's own (from the network, counted on since the phone was saved) would put the clock back.
		await sh("settings put global auto_time 0");
		await sh(`cmd alarm set-time ${Date.now() + 300}`);
		if (/^[\w+/-]+$/.test(zone)) await sh(`[ "$(getprop persist.sys.timezone)" = "${zone}" ] || cmd alarm set-timezone "${zone}"`);
		report("clock set");
		await useBrowser(vm, appPort() ?? wisp, (l) => void lines.push(l)).catch((e) => void lines.push(String(e)));
		await sh(NETWORK_RENEW);
		mark("network");
		void connectDevices(vm, (l) => void lines.push(l)).catch((e) => lines.push(`devices: ${e}`));
		if (askSite) report("site", await sh("sleep 3; curl -sS -m 20 --capath /apex/com.android.conscrypt/cacerts -o /dev/null -w '%{http_code} %{size_download} %{time_total}' https://raw.githubusercontent.com/torvalds/linux/master/MAINTAINERS"));
	})();
	if (mine) {
		const kept = saver = new Saver(vm, phone, old?.saved.seq ?? 0);
		for (const k of ["pointerdown", "pointerup", "keydown"]) addEventListener(k, () => { kept.used = performance.now(); }, true);
		// The last minute may not be saved yet; and once Android switches off, it is too late.
		addEventListener("powermenu", () => { if (kept.used > kept.last) void kept.save(); });
		// Android would now restart into a recovery system, which this phone has not: it gives up, and the page does the rest.
		// Any app can write to Android's log; that init was asked to prepare the recovery, only the system can bring about.
		addEventListener("factoryreset", async () => {
			const n = lines.length;
			for (let i = 0; i < 60; i++) {
				if (lines.slice(Math.max(0, n - 40)).some((l) => /init: .*setup-bcb/.test(l))) {
					report("factory reset");
					localStorage.setItem(WIPE, "1");
					return void again();
				}
				await new Promise((r) => setTimeout(r, 250));
			}
		});
		Object.assign(globalThis, { saver });
	}
	return vm;
}

/**
 * Large apps in little memory. Android takes its swap for compressed memory, and so for nearly full while most of it is
 * free, and ends the app in front; ours is a disk. And a picture's list of pages needs 64 KiB in one piece, which 4 MiB
 * in reserve rarely have: an app whose picture fails crashes.
 */
const MEMORY = `echo 24576 > /proc/sys/vm/min_free_kbytes
k=persist.device_config.lmkd_native.swap_compression_ratio; [ "$(getprop $k)" = 0 ] || { setprop $k 0; lmkd --reinit; }`;

/** What the packs fetched, and which chunks in which order (for pack.mjs's trace.json). */
function packs(): Promise<Array<{ name: string; trace: Array<[number, number]> }>> {
	const ch = new BroadcastChannel("kw-pack"), id = Math.random();
	return new Promise((done) => {
		ch.onmessage = (e) => {
			if (e.data?.t !== "answer" || e.data.id !== id) return;
			ch.close();
			done(e.data.packs);
		};
		ch.postMessage({ t: "ask", id });
	});
}

// The page is a phone's screen: it never zooms, scrolls or selects. Safari ignores the viewport's user-scalable.
for (const k of ["gesturestart", "gesturechange", "gestureend", "touchstart", "touchmove", "dblclick", "selectstart"])
	document.addEventListener(k, (e) => (e.target as Element).closest?.("button") || e.preventDefault(), { passive: false });
// iPhones have no full screen for pages, only for pages on the Home Screen.
$("#hint").hidden = !!app || !/iPhone/.test(navigator.userAgent) || matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches;
/** For a developer: records what a start (its first `start` ms) and then `use` read, and with ?record the shaders, for pack.mjs (serve.mjs saves them). */
async function record(name: string, use: () => Promise<unknown>, start = 15000): Promise<void> {
	await new Promise((r) => setTimeout(r, Math.max(0, start - performance.now())));
	const before = await packs();
	await use();
	const trace = (await packs()).map((p, i) => [p.name, { chunks: p.trace.map(([, c]) => c), start: before[i]!.trace.length }]);
	await fetch(`/save/${name}/trace.json`, { method: "POST", body: JSON.stringify(Object.fromEntries(trace)) });
	if (programs) await fetch(`/save/${name}/shaders.json`, { method: "POST", body: JSON.stringify(programs()) });
}
Object.assign(globalThis, { times, lines, packs, record });
// A page that is left gives its gigabyte back at once, so coming back to it starts anew.
addEventListener("pageshow", (e) => e.persisted && location.reload());
start().then((vm) => {
	addEventListener("pagehide", () => void vm.stop());
	Object.assign(globalThis, { vm, sh: (s: string, ms?: number) => shell(vm, s, ms), install: async (file: Blob) => {
		const said = await install(vm, file);
		// Nobody touched the phone, but it is to be saved.
		if (saver) saver.used = performance.now();
		return said;
	} });
}, (e: Error) => {
	console.error(e);
	report("failed", String(e));
	failed(e);
	// A saved phone that does not start any more (another kernel, a damaged file) must not lock its owner out.
	void find().then((old) => { $("#new").hidden = !old; }, () => {});
});
$("#new").addEventListener("click", async () => {
	if (!confirm(text.erase)) return;
	await forget();
	location.reload();
});
