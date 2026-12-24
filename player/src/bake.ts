// Makes the published phone (a developer's page, not deployed): boots Android cold with no internet, moves what it can
// of Android's memory to a swap disk, and saves the machine and its disks through the development server.
import { encodeSnapshot } from "../../js/core/snapshot.ts";
import { quietForSnapshot } from "../../web/src/android-manifest.ts";
import { mjpegCamera } from "./devices-camera.ts";
import { shell, show, startPhone, touch } from "./phone.ts";

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => Number(q.get(k) ?? d);
// The part of an iPhone's screen that a page on the Home Screen has (402 x 812 points), 720 pixels wide.
const screen = { width: num("w", 720), height: num("h", 1456), dpi: num("dpi", 280), hz: num("hz", 60) };
const memoryMiB = num("mem", 1024), cpus = num("cpus", 4), name = q.get("name") ?? "phone";
const out = document.querySelector("pre")!;
const t0 = performance.now();
const say = (s: string) => {
	out.textContent += `${((performance.now() - t0) / 1000).toFixed(1)} s  ${s}\n`;
	console.log(s);
};
/** Sends the parts one after the other, 32 MiB at a time: a browser has little room for a Blob of all of them. */
const put = async (file: string, parts: BlobPart[]) => {
	const box = new Uint8Array(32 << 20);
	let n = 0, first = true;
	const send = async () => {
		const r = await fetch(`/save/${name}/${file}${first ? "" : "?more"}`, { method: "POST", body: box.slice(0, n) });
		if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
		n = 0;
		first = false;
	};
	const bytes = async (p: BlobPart) => p instanceof Uint8Array ? p : ArrayBuffer.isView(p) ? new Uint8Array(p.buffer, p.byteOffset, p.byteLength)
		: new Uint8Array(p instanceof ArrayBuffer ? p : await new Response(p).arrayBuffer());
	for (const part of parts) for (let at = 0, p = await bytes(part); at < p.length;) {
		const k = Math.min(p.length - at, box.length - n);
		box.set(p.subarray(at, at + k), n);
		at += k;
		if ((n += k) === box.length) await send();
	}
	if (n || first) await send();
};

let home!: () => void;
const atHome = new Promise<void>((r) => (home = r));
const image = await (await fetch("/image.json")).json();
const lines: string[] = [];
const vm = await startPhone({
	kernel: new URL("unkernel.wasm", location.href), gl: new URL("virgl/virgl.mjs", location.href), screen, memoryMiB, cpus,
	distro: { kind: "http", url: new URL("/image.erofs", location.href).href, readOnly: true, prefetch: false, sha256: image.sha256, remap: image.remap },
	disks: [{ kind: "bake", name: "data", size: 2 ** 32, template: q.has("data") ? new URL(`/save/${q.get("data")}/data.kwsparse`, location.href).href : "bundled" }, { kind: "bake", name: "swap", size: 2 ** 31 }],
	log: (l) => {
		lines.push(l);
		if (/unkwatch: home screen/.test(l)) home();
	},
	sound: true, soundIn: true, camera: q.has("camera") && mjpegCamera((l) => void lines.push(l)), profile: q.has("profile"),
});
const canvas = document.querySelector("canvas")!;
show(vm, canvas, screen);
touch(vm, canvas);
say("booting");

/** Waits until Android has been quiet (under `busy` of one CPU) for `s` seconds. */
async function settle(s = 20, busy = 0.4) {
	let calm = 0;
	const idle = async () => Number((await shell(vm, "head -1 /proc/stat")).split(/\s+/)[4]) / 100;
	for (let was = await idle(); calm < s; ) {
		await new Promise((r) => setTimeout(r, 5000));
		const now = await idle();
		calm = cpus - (now - was) / 5 < busy ? calm + 5 : 0;
		was = now;
	}
	say("quiet");
}

/** Leaves only what a phone at rest needs: with its memory full of idle apps, Android reads its files again and again. */
async function trim() {
	const used = "grep -E 'MemFree|MemAvailable|AnonPages|^Cached|Shmem:' /proc/meminfo | tr -s ' \\n' ' '";
	say(await shell(vm, used));
	await shell(vm, `stop kwlook
device_config set_sync_disabled_for_tests persistent
device_config put activity_manager max_cached_processes 14
settings put global activity_manager_constants max_cached_processes=14
am kill-all
kill -10 $(pidof system_server com.android.systemui com.android.launcher3)
sleep 5; am kill-all
# The clock's jump at a resume would start the whole Clock app, only to set alarms again that a new phone has not.
pm disable com.android.deskclock/.AlarmInitReceiver
# There is no battery to report: a full one, not an unknown one.
for s in "present 1" "status 5" "level 100"; do dumpsys battery set $s; done
sync`, 120000);
	say(await shell(vm, used));
}

/** The apps that a visitor opens first. */
const FIRST = ["com.android.settings/.Settings", "com.android.documentsui/.LauncherActivity", "org.lineageos.glimpse/.MainActivity",
	"org.fossify.filemanager/.activities.SplashActivity.Green", "org.fossify.math/.activities.SplashActivity.Green",
	"ws.xsoh.etar/com.android.calendar.AllInOneActivity", "org.fossify.notes/.activities.SplashActivity.Green", "com.android.deskclock/.DeskClock"];

/**
 * Opens those apps and leaves them, so that their processes and windows stay in the phone, as on one that is in use: an
 * app's first start reads some hundred MB of the disks, coming back to it a few.
 */
async function visit() {
	for (const app of FIRST) say(`${app}: ${(await shell(vm, `am start -W -n ${app} | grep TotalTime; sleep 4; input keyevent 3; sleep 3`, 120000))}`);
}

/** Moves what can be moved to the swap disk: kswapd reclaims until `keep` MiB more are free, then the limit goes back. */
async function shrink(free = 0) {
	// Some 260 MiB cannot go, however much there is: asked for more than there is to free, the kernel stops, out of memory.
	free ||= (Number(/MemTotal:\s+(\d+)/.exec(await shell(vm, "cat /proc/meminfo"))?.[1]) / 1024) - 280;
	const old = (await shell(vm, "cat /proc/sys/vm/min_free_kbytes")).trim();
	say(await shell(vm, `stop lmkd; sync
echo ${Math.round(free * 1024)} > /proc/sys/vm/min_free_kbytes`));
	for (let i = 0, last = -1; i < 20; i++) {
		await new Promise((r) => setTimeout(r, 3000));
		const used = await shell(vm, "grep -E 'MemFree|AnonPages|^Mapped|Shmem:|SwapFree' /proc/meminfo | tr -s ' \\n' ' '", 120000);
		say(used);
		const n = Number(/MemFree: (\d+)/.exec(used)?.[1]);
		if (last > 0 && n - last < 2048) break;
		last = n;
	}
	say(await shell(vm, `echo ${old} > /proc/sys/vm/min_free_kbytes; start lmkd; cat /proc/swaps`, 120000));
}

/**
 * Scrolls a list and opens the app drawer and the shade, `n` times each: the translator keeps in the snapshot which code
 * ran often, and what draws a moving screen would otherwise be cold in every visitor's first seconds.
 */
async function practise(n: number) {
	const drag = async (from: number, to: number, ms: number) => {
		const s = performance.now();
		for (let t; (t = (performance.now() - s) / ms) < 1; ) {
			vm.evdev!.touch(0, [0.5, from + (to - from) * t]);
			await new Promise((r) => setTimeout(r, 8));
		}
		vm.evdev!.touch(0, null);
		await new Promise((r) => setTimeout(r, 500));
	};
	if (!n) return;
	await shell(vm, "am start -W -n com.android.settings/.Settings >/dev/null; sleep 1", 60000);
	for (let i = 0; i < n; i++) await drag(...(i % 2 ? [0.35, 0.75] : [0.75, 0.35]) as [number, number], 660);
	await shell(vm, "input keyevent 3; sleep 1");
	for (let i = 0; i < n / 4; i++) {
		await drag(0.8, 0.2, 250);
		await shell(vm, "input keyevent 3");
		await drag(0.002, 0.6, 300);
		await shell(vm, "cmd statusbar collapse; sleep 1");
	}
	say("practised");
}

/** The system's files of which a start and the usual apps read the most, for their size. */
const HOT = `/system_ext/priv-app/SystemUI/oat/arm64/SystemUI.odex /system_ext/priv-app/Settings/Settings.apk
/system/framework/framework.jar /system_ext/priv-app/SystemUI/SystemUI.apk /system/apex/com.android.art.apex
/system/framework/services.jar /system_ext/priv-app/Launcher3QuickStep/oat/arm64/Launcher3QuickStep.odex
/system/apex/com.android.i18n.apex /system_ext/priv-app/Launcher3QuickStep/Launcher3QuickStep.apk
/product/app/ws.xsoh.etar/oat/arm64/ws.xsoh.etar.vdex /system/apex/com.android.mediaprovider.apex
/system/apex/com.android.permission.apex /system/priv-app/DocumentsUI/DocumentsUI.apk
/product/app/org.fossify.filemanager/oat/arm64/org.fossify.filemanager.vdex /product/app/Glimpse/Glimpse.apk
/product/app/org.fossify.filemanager/org.fossify.filemanager.apk /product/app/org.fossify.notes/org.fossify.notes.apk
/system/apex/com.android.runtime.apex /system/apex/com.android.conscrypt.apex
/product/app/org.fossify.notes/oat/arm64/org.fossify.notes.vdex
/product/app/org.fossify.math/oat/arm64/org.fossify.math.vdex /product/app/DeskClock/DeskClock.apk
/system/framework/arm64/boot-framework.oat /product/app/org.fossify.math/org.fossify.math.apk
/product/fonts/GoogleSansFlex-Regular.ttf /system/framework/oat/arm64/services.odex
/vendor/apex/com.android.hardware.graphics.composer.drm_hwcomposer_upstream.apex /system/fonts/Roboto-Regular.ttf`.replace(/\n/g, " ");

/**
 * Copies those files to the data disk (its overlay's upper layer) and saves the disk; the phone is then made from it, with
 * ?data=NAME. The system image is compressed in clusters: a page of it costs 256 KiB or more, one of the data disk itself.
 */
async function seed() {
	await settle(10);
	// Opened for writing, a file is copied; its time and content stay.
	// And Android need not read the whole of an app's code when it starts one.
	say(await shell(vm, `for f in ${HOT}; do true >> $f || echo "not copied: $f"; done
sed -i -E 's/^(dalvik.vm.madvise.*size)=.*/\\1=0/' /system/build.prop; grep madvise /system/build.prop; sync; df -k /data | tail -1`, 900000));
	await save(true);
}

async function save(seeding = false) {
	say("saving");
	await quietForSnapshot(vm);
	let failed: unknown;
	await vm.snapshot({
		// Only the files' pages that programs have mapped stay.
		dropCaches: true, commitTimeoutMs: 120000,
		commit: async () => {
			for (const [i, file] of (seeding ? ["data"] : ["data", "swap"]).entries()) {
				const d = await vm.exportDisk(i);
				say(`${file}: ${(d.blocks / 256).toFixed(0)} MiB`);
				await put(`${file}.kwsparse`, d.parts);
			}
		},
		hold: async (snap) => {
			if (seeding) return "stop";
			try {
				say(`memory in use ${((snap.memory.byteLength - (snap.freeBytes ?? 0)) / 2 ** 20).toFixed(0)} MiB, graphics ${((snap.gpu?.byteLength ?? 0) / 2 ** 20).toFixed(0)} MiB`);
				await put("machine.kwsnap", [encodeSnapshot(snap) as Uint8Array<ArrayBuffer>]);
				await put("phone.json", [new TextEncoder().encode(JSON.stringify({ screen, memoryMiB, cpus, fingerprint: snap.fingerprint, image: image.sha256 }))]);
				return "stop";
			} catch (e) {
				failed = e;
				return "continue";
			}
		},
	});
	if (failed) throw failed;
	say("saved");
}

/** Installs an app of ours, as part of the phone. */
async function install(url: string) {
	const apk = new Uint8Array(await (await fetch(url)).arrayBuffer());
	const r = await vm.exec("sh", ["-c", "f=/data/local/tmp/page.apk; cat > $f && pm install $f; rm $f"], { user: 0, input: apk });
	say(`${url}: ${r.stdout}${r.stderr}`.trim());
}

/** The whole of it. */
async function make() {
	// From the start: without it, the usual apps do not fit beside each other.
	say(await shell(vm, `mkswap /dev/block/wdc && swapon /dev/block/wdc
echo 0 > /proc/sys/vm/page-cluster; echo 100 > /proc/sys/vm/swappiness
setprop persist.device_config.lmkd_native.swap_compression_ratio 0; lmkd --reinit`));
	await settle(10);
	await install("/share.apk");
	await trim();
	await visit();
	await settle(25);
	await shrink();
	// A rehearsal of a start (the clock jumps, the visitor has another time zone, the first touch opens the apps): what
	// it reads stays in memory. Reading it at a start costs more, as the system's files come in clusters of 128 KiB or more.
	await shell(vm, `for f in /sys/class/bdi/*/read_ahead_kb; do echo ${num("ahead", 16)} > $f; done
date -s @$(($(date +%s) + 3600)) >/dev/null; service call SurfaceFlinger 1004 >/dev/null; sleep 8
cmd alarm set-timezone Asia/Shanghai; sleep 5; cmd alarm set-timezone GMT; sleep 3
input swipe ${[0.5, 0.79, 0.5, 0.2].map((f, i) => Math.round(f * (i % 2 ? screen.height : screen.width))).join(" ")} 250; sleep 3; input keyevent 4; input keyevent 3
date -s @$(($(date +%s) - 3620)) >/dev/null; sleep 5`, 90000);
	// ?again: opened once more, now that their memory is on the swap disk. What coming back to them takes is then in memory,
	// but the machine that a visitor loads first is twice as large (241 instead of 114 MB).
	if (q.has("again")) await visit();
	// The clock and the time zone woke every app, and their memory came back: away with it again, but for what the
	// rehearsal of a start needs most (what kswapd finds used last).
	await shell(vm, `for p in ${[...FIRST.map((a) => a.split("/")[0]), "com.google.android.gms", "com.android.providers.media.module", "com.android.permissioncontroller", "android.ext.services"].join(" ")}; do am compact full $p; done`, 60000);
	await shrink(memoryMiB * num("keep", 0.45));
	await practise(num("practise", 12));
	await settle(5);
	say(await shell(vm, "ps -A -o RSS,NAME | grep -E 'settings|deskclock|documentsui'; grep -E 'MemFree|AnonPages|^Mapped|^Cached|SwapFree|SwapCached' /proc/meminfo | tr -s ' \\n' ' '"));
	await save();
}

Object.assign(globalThis, { vm, lines, seed, make, save, settle, trim, shrink, install, sh: (s: string, ms?: number) => shell(vm, s, ms) });
await atHome;
say("home screen");
// The image's own watcher only reports a boot's progress.
await shell(vm, "stop unkwatch");
