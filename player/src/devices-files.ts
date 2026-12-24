// Photos and files from this device into Android, and out of it. Safari opens its picker only from a tap on the page, so a small button
// shows while an app of Android's is open that picks or shows files: the photo picker, the file chooser, the gallery and
// the file manager. What is chosen goes to Android's gallery or its downloads, and shows up in the app that is open.
// The other way is "This device" in Android's share sheet (android/share/): a button then hands the files to this
// device's own share sheet, which also only opens from a tap.
import type { WorkerKernel } from "../../js/core/worker-host.ts";
import { shell } from "./phone.ts";

const LOOK = "position:fixed;right:14px;bottom:19%;padding:8px 14px;border:0;border-radius:18px;background:#1a73e8;color:#fff;font:600 14px system-ui;box-shadow:0 1px 6px #0006;white-space:nowrap";
const PHOTOS = /photopicker|\.glimpse\//i, FILES = /documentsui\/|filemanager\//i;
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

export function filesButton(vm: WorkerKernel, log: (l: string) => void): (component: string) => void {
	const label = document.createElement("label"), text = document.createElement("span"), input = document.createElement("input");
	label.id = "add";
	label.hidden = true;
	label.style.cssText = LOOK;
	input.type = "file";
	input.multiple = true;
	input.style.cssText = "position:absolute;inset:0;opacity:0;width:100%";
	label.append(text, input);
	document.body.append(label);
	// The page takes every touch for Android (main.ts), which would keep this one from being a tap.
	for (const k of ["touchstart", "touchmove"]) label.addEventListener(k, (e) => e.stopPropagation());
	let what: "photos" | "files" | undefined, busy = false;
	const show = () => {
		label.hidden = !what && !busy;
		if (!busy) text.textContent = what === "photos" ? "+ Photos from this device" : "+ Files from this device";
	};
	input.addEventListener("change", async () => {
		const list = [...input.files ?? []];
		// The same file can be chosen again.
		input.value = "";
		if (!list.length || busy) return;
		busy = input.disabled = true;
		let failed = 0;
		for (const [i, f] of list.entries()) {
			const of = list.length > 1 ? `${i + 1} of ${list.length}` : "";
			await put(vm, f, (part) => { text.textContent = `Adding ${of} ${Math.floor(part * 100)}%`; }).catch((e) => {
				failed++;
				log(`files: ${e}`);
			});
		}
		if (failed) {
			text.textContent = `${failed} could not be added`;
			await new Promise((r) => setTimeout(r, 2500));
		}
		busy = input.disabled = false;
		show();
	});
	return (component) => {
		what = PHOTOS.test(component) ? "photos" : FILES.test(component) ? "files" : undefined;
		// With JPEG named, Safari turns the iPhone's HEIC photos into it.
		input.accept = what === "photos" ? "image/jpeg,image/png,image/gif,image/webp,video/*" : "";
		show();
	};
}

/** Hears the share sheet's entry, line by line, and offers what it was given to this device. */
export function shared(vm: WorkerKernel, log: (l: string) => void): (line: string) => void {
	const button = document.createElement("button");
	button.id = "save";
	button.hidden = true;
	button.style.cssText = `${LOOK};z-index:1`;
	for (const k of ["touchstart", "touchmove"]) button.addEventListener(k, (e) => e.stopPropagation());
	document.body.append(button);
	let list: Array<Promise<File>> = [], text: string | undefined, what: ShareData | undefined;
	button.addEventListener("click", () => {
		button.hidden = true;
		if (!what) return;
		if (navigator.canShare?.(what)) navigator.share(what).catch((e) => e.name !== "AbortError" && log(`share: ${e}`));
		else for (const f of what.files ?? []) {
			const a = document.createElement("a"), url = URL.createObjectURL(f);
			a.href = url;
			a.download = f.name;
			a.click();
			setTimeout(() => URL.revokeObjectURL(url), 60000);
		}
	});
	const get = async (type: string, path: string) => {
		const p = await vm.spawn("sh", ["-c", `cat ${quote(path)} && rm ${quote(path)}`], { pty: false, user: 0 });
		void p.stderr.cancel().catch(() => {});
		return new File([await new Response(p.stdout as ReadableStream<Uint8Array<ArrayBuffer>>).blob()], path.slice(path.lastIndexOf("/") + 1), { type });
	};
	return (line) => {
		const [kind, a = "", ...path] = line.split(" ");
		if (kind === "file") list.push(get(a, path.join(" ")));
		else if (kind === "text") text = decodeURIComponent(a);
		else if (kind === "done") {
			const files = list, words = text;
			list = [];
			text = undefined;
			if (!files.length && !words) return;
			button.textContent = "Getting it from Android";
			button.hidden = false;
			what = undefined;
			void Promise.all(files).then((f) => {
				what = f.length ? { files: f } : { text: words! };
				button.textContent = f.length > 1 ? `Share ${f.length} files on this device` : f.length ? `Share ${f[0]!.name.slice(0, 24)} on this device` : "Share the text on this device";
			}).catch((e) => {
				button.hidden = true;
				log(`share: ${e}`);
			});
		}
	};
}

/** Writes a file into Android as it is read, however large it is, and tells Android's media library. */
export async function put(vm: WorkerKernel, f: File, part: (p: number) => void): Promise<string> {
	const media = /^(image|video)\//.test(f.type), dir = `/storage/emulated/0/${media ? "DCIM/iPhone" : /^audio\//.test(f.type) ? "Music" : "Download"}`;
	// Safari calls every photo from the camera "image.jpg".
	const name = f.name.replace(/[/\0-\x1f\\:*?"<>|]/g, "_").replace(/^\.+/, "") || "file", dot = name.lastIndexOf("."), [stem, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
	const to = (await shell(vm, `mkdir -p ${dir}; n=${quote(stem)}; e=${quote(end)}; f="${dir}/$n$e"; i=1; while [ -e "$f" ]; do f="${dir}/$n-$i$e"; i=$((i+1)); done; echo "$f"`)).trim();
	const p = await vm.spawn("sh", ["-c", `cat > ${quote(to)}`], { pty: false, user: 0 });
	void p.stdout.cancel().catch(() => {});
	const why = new Response(p.stderr).text().catch(() => "");
	let n = 0;
	await f.stream().pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
		transform(b, c) {
			part((n += b.length) / f.size);
			c.enqueue(b);
		},
	})).pipeTo(p.stdin as WritableStream<Uint8Array<ArrayBuffer>>).catch(() => {});
	await p.ended;
	const size = Number(await shell(vm, `stat -c %s ${quote(to)}`));
	if (size !== f.size) {
		await shell(vm, `rm -f ${quote(to)}`);
		throw new Error(`${f.name}: ${size} of ${f.size} bytes; ${await why}`);
	}
	// A photo without a date of its own has the file's.
	await shell(vm, `touch -d @${Math.floor(f.lastModified / 1000)} ${quote(to)}; am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d ${quote(`file://${encodeURI(to).replace(/[?#']/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`)}`);
	return to;
}
