// The browser's motion sensors, as Android has them: nine numbers, the accelerometer (m/s2), the gyroscope (rad/s) and
// the magnetometer (uT), each on the axes x to the right, y to the top and z out of the screen.
import type { Source } from "./devices-app.ts";

type V = [number, number, number];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a: V, b: V, k = 1): V => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const times = (a: V, k: number): V => [a[0] * k, a[1] * k, a[2] * k];
const length = (a: V) => Math.sqrt(dot(a, a));

/** The Earth's field in uT, about that of the middle latitudes: to the north, and downward. */
const NORTH = 30, DOWN = 35;

/**
 * Safari gives no magnetometer, only the compass made of it: a field that leads Android to the same heading. Its
 * direction on the ground is measured; its strength and slope are not. `gravity` is the accelerometer at rest.
 */
export function fieldOf(gravity: V, heading: number): V | null {
	const g = length(gravity);
	if (!(g > 1)) return null;
	const up = times(gravity, 1 / g);
	// The heading is that of the phone's top; of the camera's direction when the phone stands upright.
	const level = (v: V) => add(v, up, -dot(v, up));
	let ahead = level([0, 1, 0]);
	if (length(ahead) < 0.35) ahead = level([0, 0, up[1] > 0 ? -1 : 1]);
	ahead = times(ahead, 1 / length(ahead));
	const h = heading * Math.PI / 180, left = cross(up, ahead);
	const north = add(times(ahead, Math.cos(h)), left, Math.sin(h));
	return add(times(north, NORTH), up, -DOWN);
}

interface Asks { requestPermission?(): Promise<string> }

export function webMotion(log: (l: string) => void): Source | undefined {
	if (typeof DeviceMotionEvent === "undefined") return undefined;
	const asks = (DeviceMotionEvent as unknown as Asks).requestPermission ? DeviceMotionEvent as unknown as Required<Asks> : undefined;
	// iPhones have the signs of the accelerometer the other way round, and WebKit names the gyroscope's axes x, y, z in order.
	const safari = /Apple/.test(navigator.vendor), sign = safari ? -1 : 1, rad = Math.PI / 180;
	let hear: ((v: Array<number | null>) => void) | undefined, still: V | undefined, heading: number | undefined, allowed = !asks;
	const moved = (e: DeviceMotionEvent) => {
		const a = e.accelerationIncludingGravity, r = e.rotationRate;
		if (a?.x == null || a.y == null || a.z == null) return;
		const acc: V = [sign * a.x, sign * a.y, sign * a.z];
		still = still ? add(times(still, 0.9), acc, 0.1) : acc;
		const g = r?.alpha == null ? [null, null, null] : safari ? [r.alpha * rad, r.beta! * rad, r.gamma! * rad] : [r.beta! * rad, r.gamma! * rad, r.alpha * rad];
		hear?.([...acc, ...g, ...((heading !== undefined && fieldOf(still, heading)) || [null, null, null])]);
	};
	const turned = (e: DeviceOrientationEvent & { webkitCompassHeading?: number; webkitCompassAccuracy?: number }) => {
		// Below 0: the compass does not know.
		if (e.webkitCompassHeading !== undefined) heading = (e.webkitCompassAccuracy ?? 0) < 0 ? undefined : e.webkitCompassHeading;
	};
	const listen = () => {
		addEventListener("devicemotion", moved);
		addEventListener("deviceorientation", turned);
	};
	// The browser asks only out of a tap, once for every load of the page; it remembers a yes, not that it was asked.
	const tapped = () => {
		removeEventListener("touchend", tapped, true);
		removeEventListener("click", tapped, true);
		asks!.requestPermission().then((r) => {
			log(`motion: ${r}`);
			allowed = r === "granted";
			if (allowed && hear) listen();
		}, (e) => log(`motion: ${e}`));
	};
	return {
		start(h) {
			hear = h;
			if (allowed) return listen();
			addEventListener("touchend", tapped, true);
			addEventListener("click", tapped, true);
		},
		stop() {
			hear = heading = undefined;
			removeEventListener("devicemotion", moved);
			removeEventListener("deviceorientation", turned);
			removeEventListener("touchend", tapped, true);
			removeEventListener("click", tapped, true);
		},
	};
}
