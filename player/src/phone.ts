// One Android phone: made from a cold boot (tools/bake) or resumed from the published snapshot, drawn on a canvas.
import { createKernelOn, type KernelHandle } from "../../js/core/instance.ts";
import type { WorkerKernel } from "../../js/core/worker-host.ts";
import type { KernelSnapshot } from "../../js/core/snapshot.ts";
import { gpuGl, lineageCmdline } from "../../web/src/android-gpu.ts";
import { keyEvents, TouchScreen } from "../../web/src/android-input.ts";
import { domCodeToLinux } from "../../js/core/input.ts";
import { fetchKept } from "./local.ts";
import { unpacked } from "./unpack.ts";
import { playerPlatform } from "./platform.ts";

export interface Screen { width: number; height: number; dpi: number; hz?: number }
export const BTN_LEFT = 0x110, KEY_BACK = 158, KEY_HOME = 172, KEY_POWER = 116;

/** The height of the strip that Android's shade is pulled from, in the page's pixels. */
const STRIP = 48;

export interface PhoneOptions {
	kernel: URL;
	gl: URL;
	screen: Screen;
	memoryMiB: number;
	cpus: number;
	distro: unknown;
	disks: unknown[];
	restore?: KernelSnapshot;
	log?: (line: string) => void;
	/** Where Android's sound goes; true: nowhere, but Android has a sound card. */
	sound: unknown;
	/** Where Android's recordings come from; true: silence. A phone keeps the choice it was made with. */
	soundIn?: unknown;
	/** Android's camera (devices-camera.ts), for a kernel with kernel/camera.patch. A phone keeps the choice it was made with. */
	camera?: unknown;
	/** The Wisp server that carries Android's internet; without one it has a network card and no connection. */
	wisp?: string;
	profile?: boolean;
	/** Compile code after 2^jit instructions, not the kernel's 2^17: to have everything compiled before the phone is saved. */
	jit?: number;
}

export async function startPhone(o: PhoneOptions): Promise<WorkerKernel> {
	const bytes = await unpacked(await fetchKept(o.kernel.href));
	const text = new TextDecoder();
	let line = "";
	return await createKernelOn(playerPlatform(o.kernel, o.gl), {
		worker: true, cpus: o.cpus, ...(o.jit ? { jit: o.jit } : {}), kernel: bytes, memoryMiB: o.memoryMiB, vsock: true,
		cmdline: lineageCmdline(o.restore ? null : { mode: "no" } as never, o.screen.dpi),
		restore: o.restore, transferRestore: true, sound: o.sound, soundIn: o.soundIn ?? false, camera: (o.camera ?? false) as never, net: { kind: "net", backend: { kind: "wisp", servers: [o.wisp || "wss://offline.invalid/"] } },
		distro: o.distro as never, disks: o.disks as never,
		gpu: true, gl: gpuGl(o.gl, true), display: o.screen,
		...(o.profile ? { profile: true } : {}),
		onOutput: (b: Uint8Array) => {
			line += text.decode(b, { stream: true });
			for (let i; (i = line.indexOf("\n")) >= 0; line = line.slice(i + 1)) o.log?.(line.slice(0, i).trimEnd());
		},
		log: (m: string) => o.log?.(m),
	} as never) as unknown as WorkerKernel;
}

/** Runs a shell script in Android as root. */
export async function shell(vm: KernelHandle, script: string, ms = 60000): Promise<string> {
	const r = await vm.exec("sh", ["-c", script], { signal: AbortSignal.timeout(ms) });
	return `${r.stdout}${r.stderr}`.trim();
}

/** Draws the phone's screen; `drew` is told of each new picture. */
export function show(vm: WorkerKernel, canvas: HTMLCanvasElement, screen: Screen, drew: () => void = () => {}): void {
	canvas.width = screen.width;
	canvas.height = screen.height;
	// The renderer's picture itself becomes the canvas's, whatever its size: a 2D canvas would hold a copy.
	const out = canvas.getContext("bitmaprenderer", { alpha: false })!;
	const frame = () => {
		const picture = vm.gl?.gpu?.takeFrame();
		if (picture) {
			out.transferFromImageBitmap(picture);
			drew();
		}
		requestAnimationFrame(frame);
	};
	requestAnimationFrame(frame);
}

/** Fingers, mouse and keys on the canvas become Android's touchscreen and keyboard. */
export function touch(vm: WorkerKernel, canvas: HTMLCanvasElement): void {
	const input = vm.evdev!;
	const press = (code: number) => {
		input.key(code, true);
		setTimeout(() => input.key(code, false), 60);
	};
	const at = (e: MouseEvent): [number, number] => {
		const r = canvas.getBoundingClientRect();
		return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
	};
	// The wheel is a swipe by a finger of its own, the tenth.
	let pos: [number, number] = [0, 0], swiping = false;
	const wheel = new TouchScreen({
		tablet: (x, y) => {
			pos = [x, y];
			if (swiping) input.touch(9, pos);
		},
		finger: (down) => void input.touch(9, (swiping = down) ? pos : null),
		back: () => press(KEY_BACK),
	});
	/** The pointers on the screen; a pointer's place is its finger's slot. */
	const fingers: Array<number | undefined> = [];
	/**
	 * A finger that began in the top strip and has not said yet what it wants. Android's shade is pulled from its very edge,
	 * where an iPhone's own is as well: in the strip any pull downward counts as one from the edge.
	 */
	let top: { slot: number; from: [number, number]; x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined;
	const settle = (from = top?.from) => {
		if (!top) return;
		clearTimeout(top.timer);
		input.touch(top.slot, from!);
		top = undefined;
	};
	const lift = (slot: number) => {
		if (slot < 0) return;
		if (top?.slot === slot) settle();
		fingers[slot] = undefined;
		input.touch(slot, null);
	};
	canvas.addEventListener("pointerdown", (e) => {
		if (e.pointerType === "mouse" && e.button !== 0) return;
		wheel.end();
		let slot = fingers.indexOf(undefined);
		if (slot < 0) slot = fingers.length;
		if (slot > 8) return;
		fingers[slot] = e.pointerId;
		canvas.setPointerCapture(e.pointerId);
		settle();
		if (e.pointerType === "touch" && e.clientY - canvas.getBoundingClientRect().top < STRIP)
			top = { slot, from: at(e), x: e.clientX, y: e.clientY, timer: setTimeout(() => settle(), 200) };
		else input.touch(slot, at(e));
	});
	canvas.addEventListener("pointermove", (e) => {
		const slot = fingers.indexOf(e.pointerId);
		if (slot < 0) return;
		if (top?.slot === slot) {
			const dx = Math.abs(e.clientX - top.x), dy = e.clientY - top.y;
			if (Math.max(dx, Math.abs(dy)) < 6) return;
			settle(dy > dx ? [top.from[0], 0] : top.from);
		}
		input.touch(slot, at(e));
	});
	for (const kind of ["pointerup", "pointercancel"] as const) canvas.addEventListener(kind, (e) => lift(fingers.indexOf(e.pointerId)));
	const caps = { guestCaps: false };
	for (const kind of ["keydown", "keyup"] as const) addEventListener(kind, (e) => {
		const code = domCodeToLinux(e.code);
		// The browser keeps its own shortcuts.
		if (code === undefined || (kind === "keydown" && (e.metaKey || e.ctrlKey))) return;
		e.preventDefault();
		for (const [c, down] of keyEvents(code, kind === "keydown", e.getModifierState("CapsLock"), caps)) input.key(c, down);
	});
	// The page hears nothing of what is released while it is away.
	const release = () => {
		wheel.end();
		fingers.forEach((id, slot) => id !== undefined && lift(slot));
		input.releaseAll();
	};
	addEventListener("blur", release);
	document.addEventListener("visibilitychange", () => document.hidden && release());
	canvas.addEventListener("contextmenu", (e) => { e.preventDefault(); if (e.button === 2) press(KEY_BACK); });
	canvas.addEventListener("wheel", (e) => {
		e.preventDefault();
		const [x, y] = at(e);
		if (fingers.every((id) => id === undefined)) wheel.input({ kind: "wheel", x, y, deltaY: e.deltaY });
	}, { passive: false });
}
