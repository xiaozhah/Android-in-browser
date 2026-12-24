// Boots Android in a headless Chromium with a made-up camera, adds the files that a camera needs to its data disk,
// boots again from that disk and opens the camera app. For .github/workflows/camera-test.yml.
//   node camera.mjs URL OUT   (OUT: where the pictures and the log go; the server serves /camera.tar.gz)
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";

const [, , url, out] = process.argv, t0 = Date.now();
mkdirSync(out, { recursive: true });
const say = (s) => {
	const l = `[${((Date.now() - t0) / 1000).toFixed(0)} s] ${s}`;
	console.log(l);
	appendFileSync(`${out}/log.txt`, `${l}\n`);
};
const browser = await chromium.launch({ channel: "chromium", args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"] });
say(browser.version());

async function boot(query) {
	const page = await browser.newPage({ viewport: { width: 900, height: 1456 } });
	page.on("console", (m) => say(`page: ${m.text().slice(0, 300)}`));
	page.on("pageerror", (e) => say(`page error: ${e.message}`));
	await page.goto(`${url}/player/src/bake.html?${query}`);
	await page.waitForFunction(() => /home screen/.test(document.querySelector("pre").textContent), null, { timeout: 25 * 60000, polling: 2000 }).catch(async (e) => {
		say((await page.evaluate(() => (globalThis.lines ?? []).slice(-40).join("\n"))).slice(0, 6000));
		throw e;
	});
	return page;
}
const sh = async (page, script, ms = 180000) => {
	const r = await page.evaluate(([s, t]) => globalThis.sh(s, t), [script, ms]).catch((e) => `FAILED ${e.message}`);
	say(`$ ${script.slice(0, 200)}\n${r.slice(0, 7000)}`);
	return r;
};
const shot = async (page, name) => writeFileSync(`${out}/${name}.png`, Buffer.from((await page.evaluate(() => document.querySelector("canvas").toDataURL("image/png"))).split(",")[1], "base64"));

const screen = "camera=1&w=720&h=1456&dpi=280";
let page = await boot(`name=camseed&${screen}`);
await sh(page, "ls -l /dev/video*; getprop ro.build.type; df -k /data | tail -1");
await page.evaluate(async () => {
	const b = new Uint8Array(await (await fetch("/camera.tar.gz")).arrayBuffer());
	const r = await globalThis.vm.exec("sh", ["-c", "cd / && tar xzf - && sync"], { user: 0, input: b });
	console.log(`files: ${r.exitCode} ${r.stderr}`);
});
await sh(page, `sed -i 's/config.disable_cameraservice true/config.disable_cameraservice false/' /system/etc/init/zz-kw-android.rc; grep -n cameraservice /system/etc/init/zz-kw-android.rc; ls -lZ /system/bin/cameraserver /vendor/bin/hw/ /product/app/Aperture`);
await page.evaluate(() => globalThis.save(true));
await page.close();

page = await boot(`name=cam&data=camseed&${screen}`);
await new Promise((r) => setTimeout(r, 30000));
await sh(page, "getprop | grep -iE 'camera'; ps -A | grep -i camera; ls -lZ /dev/video*; logcat -d | grep -iE 'camera|ExtCam' | tail -60");
await sh(page, "dumpsys media.camera | head -80");
await sh(page, "for p in CAMERA RECORD_AUDIO ACCESS_FINE_LOCATION READ_MEDIA_IMAGES READ_MEDIA_VIDEO; do pm grant org.lineageos.aperture android.permission.$p; done; pm list packages | grep -E 'aperture|recorder'; am start -W -a android.media.action.STILL_IMAGE_CAMERA");
for (const [i, s] of [15, 20, 30].entries()) {
	await new Promise((r) => setTimeout(r, s * 1000));
	await shot(page, `camera-${i}`);
}
await sh(page, "logcat -d | grep -iE 'camera|ExtCam|aperture' | tail -120");
await sh(page, "input keyevent 27; sleep 12; find /sdcard/DCIM /sdcard/Pictures -type f | head; dumpsys media.camera | grep -iE 'client|device|error|stream' | head -40");
await shot(page, "camera-after");
say((await page.evaluate(() => globalThis.lines.filter((l) => /camera|kwcam/i.test(l)).join("\n"))).slice(0, 4000));
await page.evaluate(async () => {
	const r = await globalThis.vm.exec("sh", ["-c", "f=$(find /sdcard/DCIM /sdcard/Pictures -type f -name '*.jp*g' | grep -v thumb | head -1); [ -n \"$f\" ] && cat \"$f\""], { user: 0, encoding: "buffer" });
	return btoa(Array.from(r.stdout, (c) => String.fromCharCode(c)).join(""));
}).then((b) => b && writeFileSync(`${out}/taken.jpg`, Buffer.from(b, "base64")), (e) => say(`no picture: ${e.message}`));
await browser.close();
