// What the visitor sees outside Android: the wait before the first picture, errors, and the colour around the phone.
// The mark is the icon's phone; the light on its screen grows with the progress. Everything that moves is a transform
// or an opacity, which the browser animates without the page's own thread: that one is busy with the start.

const zh = /^zh/i.test(navigator.language);
export const text = zh ? {
	opening: "正在打开你的手机",
	starting: "正在启动 Android",
	loading: (done: number, all: number) => `正在下载 ${done} / ${all} MB`,
	hint: (menu: string, share: string) => `想要全屏：点地址栏里的${menu}，选${share}共享，再选“添加到主屏幕”`,
	outdated: "这台设备上存的是旧版手机，新版已经打不开它。点下面的“换一台新手机”换成新版，旧手机里的内容会清空。",
	unsupported: "这个浏览器还不能运行 Android。需要 iOS 27 或 macOS 27（Safari 27），或者新版的 Chrome、Edge。",
	failed: "Android 没能启动。请检查网络，然后重试。",
	retry: "重试",
	fresh: "换一台新手机",
	erase: "要删除这台设备上的手机和里面的所有内容，并换一台新的吗？",
	wisp: (to: string) => `要让这台手机的全部网络流量都经过 ${to} 吗？`,
} : {
	opening: "Opening your phone",
	starting: "Starting Android",
	loading: (done: number, all: number) => `Downloading ${done} of ${all} MB`,
	hint: (menu: string, share: string) => `For full screen: ${menu} in the address bar, ${share} Share, then Add to Home Screen`,
	outdated: "The phone kept on this device is from an older version, which is no longer published. Start with a new one below; what is on the old one will be erased.",
	unsupported: "This browser cannot run Android yet. It needs iOS 27 or macOS 27 (Safari 27), or a current Chrome or Edge.",
	failed: "Android could not start. Check your connection, then try again.",
	retry: "Try again",
	fresh: "Start a new phone",
	erase: "Delete the phone on this device, with everything in it, and start a new one?",
	wisp: (to: string) => `Send all of this phone's internet traffic through ${to}?`,
};
/** An error whose message is meant for the visitor. */
export class Plain extends Error {}

const $ = (s: string) => document.querySelector<HTMLElement>(s)!;
const splash = $("#splash"), mark = $("#mark");
document.documentElement.lang = zh ? "zh-Hans" : "en";
const glyph = (d: string) => `<svg viewBox="0 0 16 20" aria-hidden="true"><path d="${d}"/></svg>`;
// Where Safari 27 has them.
$("#hint").innerHTML = text.hint(glyph("M1 5h14M1 10h14M1 15h9"), glyph("M5 7H2v12h12V7h-3M8 13V1M4.5 4.5 8 1l3.5 3.5"));
$("#retry").textContent = text.retry;
$("#new").textContent = text.fresh;
$("#retry").addEventListener("click", () => location.reload());

/** How much of the wait is over, 0 to 1, and what is going on. */
export function progress(part: number, note: string): void {
	mark.style.setProperty("--part", String(part));
	mark.setAttribute("aria-valuenow", String(Math.round(part * 100)));
	mark.classList.toggle("busy", part >= 1);
	if ($("#note").textContent !== note) $("#note").textContent = note;
}

/** Android's first picture is there: the wait fades away over it. */
export function opened(): void {
	if (splash.classList.contains("open")) return;
	splash.classList.add("open");
	setTimeout(() => (splash.hidden = true), 400);
}

export function failed(e: Error): void {
	splash.classList.add("failed");
	$("#error").textContent = e instanceof Plain ? e.message : text.failed;
	$("#detail").textContent = e instanceof Plain ? "" : e.message;
	$("#retry").hidden = e instanceof Plain;
}

const probe = new OffscreenCanvas(8, 1).getContext("2d", { willReadFrequently: true })!;
let due = false, wait = 0;
/**
 * Makes the page's theme colour that of Android's upper edge, at most twice a second and only after a new picture. The
 * iPhone app gives its status bar this colour. Safari's own bars keep the colour of the page.
 */
export function tint(canvas: HTMLCanvasElement): void {
	if (due) return;
	due = true;
	setTimeout(() => {
		due = false;
		probe.drawImage(canvas, 0, 0, canvas.width, 4, 0, 0, 8, 1);
		const { data } = probe.getImageData(0, 0, 8, 1);
		const mean = (k: number) => Math.round(Array.from({ length: 8 }, (_, i) => data[i * 4 + k]!).reduce((a, b) => a + b) / 8);
		const colour = `rgb(${mean(0)}, ${mean(1)}, ${mean(2)})`;
		const metas = document.querySelectorAll<HTMLMetaElement>("meta[name=theme-color]");
		if (metas[0]!.content === colour) return;
		for (const m of metas) m.content = colour;
		// iOS looks at a fixed element's colour once: a new one for each colour.
		const edge = $("#edge"), next = edge.cloneNode() as HTMLElement;
		next.style.background = colour;
		edge.replaceWith(next);
	}, wait);
	wait = 500;
}
