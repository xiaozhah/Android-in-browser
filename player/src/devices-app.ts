// The iPhone's devices from the app around the page (ios/Android/Devices.swift): what a page itself cannot have, or
// only with a second question. {t, on} starts or stops one; the app answers with deviceEvent(t, values).
type Ask = { t: "motion" | "location" | "battery"; on: boolean } | { t: "haptic"; strength: number } | { t: "copy"; text: string };

const handler = (globalThis as { webkit?: { messageHandlers?: { devices?: { postMessage(m: Ask): void } } } }).webkit?.messageHandlers?.devices;
const hearing = new Map<string, (v: Array<number | null>) => void>();
if (handler) (globalThis as { deviceEvent?: unknown }).deviceEvent = (t: string, v: Array<number | null>) => hearing.get(t)?.(v);

/** Tells the app, if there is one. */
export const tellApp = handler && ((m: Ask) => handler.postMessage(m));

/** A device of the app as a source: start(hear) and stop(). */
export function fromApp(t: "motion" | "location" | "battery"): Source {
	return {
		start(hear) {
			hearing.set(t, hear);
			tellApp!({ t, on: true });
		},
		stop() {
			tellApp!({ t, on: false });
			hearing.delete(t);
		},
	};
}

/** Something that gives numbers from start() to stop(); null for one it does not know. */
export interface Source {
	start(hear: (v: Array<number | null>) => void): void;
	stop(): void;
}
