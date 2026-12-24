// For tests on a real iPhone, where nobody sees the console: a page with <meta name="report"> tells its server
// (serve.mjs --log) what happens and when, so that the last lines before a crash are known. Nothing personal: times,
// counts and errors of this page only.

const on = !!document.querySelector("meta[name=report]"), id = Math.random().toString(36).slice(2, 7), t0 = performance.now();

export function report(what: string, data: unknown = ""): void {
	if (on) void fetch("/log", { method: "POST", keepalive: true, body: JSON.stringify([id, Math.round(performance.now() - t0), what, data]) }).catch(() => {});
}

let pictures = 0, waiting = 0;
/** A new picture was drawn. */
export function drew(): void {
	pictures++;
	if (waiting) report("answer", Math.round(performance.now() - waiting));
	waiting = 0;
}

if (on) {
	report("page", { ua: navigator.userAgent, w: innerWidth, h: innerHeight, dpr: devicePixelRatio, nav: performance.getEntriesByType("navigation").map((n) => (n as PerformanceNavigationTiming).type) });
	addEventListener("error", (e) => report("error", e.message));
	addEventListener("unhandledrejection", (e) => report("rejection", String(e.reason)));
	addEventListener("pointerup", () => { waiting = performance.now(); report("touch"); }, true);
	for (const k of ["pagehide", "pageshow", "visibilitychange"]) (k === "visibilitychange" ? document : window).addEventListener(k, () => report(k, document.visibilityState));
	const disks = new BroadcastChannel("kw-pack");
	disks.onmessage = (e) => {
		if (e.data?.t === "answer" && e.data.id === id) report("disks", (e.data.packs as Array<Record<string, number>>).map((p) => [p.name, p.requests, p.misses, Math.round(p.missMs!), p.coming, p.local].join(" ")));
	};
	setInterval(() => disks.postMessage({ t: "ask", id, brief: true }), 3000);
	let last = performance.now();
	setInterval(() => {
		const now = performance.now(), late = Math.round(now - last - 2000);
		last = now;
		report("beat", { pictures, late });
		pictures = 0;
	}, 2000);
}

const asked = new URLSearchParams(document.querySelector<HTMLMetaElement>("meta[name=report]")?.content);
/** Let Android itself ask a public site once, and report how it went. */
export const askSite = asked.has("net");
/** Start the published phone, and leave the one that is kept here as it is. */
export const fresh = asked.has("fresh");
/** How much memory is left: takes 32 MiB at a time, `probe` seconds after the start, until the system ends the page. */
const probe = Number(asked.get("probe"));
if (on && probe) setTimeout(async () => {
	const held: Uint8Array[] = [];
	for (;;) {
		const b = new Uint8Array(32 << 20);
		for (let k = 0; k < b.length; k += 65536) crypto.getRandomValues(b.subarray(k, k + 65536));
		report("held", held.push(b) * 32);
		await new Promise((r) => setTimeout(r, 100));
	}
}, probe * 1000);
