// The internet from the iPhone app (ios/): it opens the connections that a page cannot. Android's Wisp packets go
// to the app and back as base64, the only form for bytes that a web view's messages have.

interface Base64 { fromBase64(s: string): Uint8Array<ArrayBuffer> }
/** A list is packets; "open" starts a session anew, "close" ends it. */
interface App { postMessage(m: string[] | { t: "open" | "close" }): void }

/** The app around this page, if there is one. */
export const app = (globalThis as { webkit?: { messageHandlers?: { network?: App } } }).webkit?.messageHandlers?.network;

/** A way to the app that relay.ts can take in place of a server. */
export function appPort(): MessagePort | undefined {
	if (!app) return;
	const { port1, port2 } = new MessageChannel();
	let out: string[] = [];
	port1.onmessage = (e: MessageEvent<ArrayBuffer | { t: "open" | "close" }>) => {
		if (!(e.data instanceof ArrayBuffer)) {
			out = [];
			return app.postMessage({ t: e.data.t });
		}
		if (out.push((new Uint8Array(e.data) as unknown as { toBase64(): string }).toBase64()) > 1) return;
		setTimeout(() => {
			if (out.length) app.postMessage(out);
			out = [];
		});
	};
	// The app calls this, and sends more once it has returned.
	(globalThis as { networkPackets?: (list: string[]) => void }).networkPackets = (list) => {
		for (const s of list) {
			const { buffer } = (Uint8Array as unknown as Base64).fromBase64(s);
			port1.postMessage(buffer, [buffer]);
		}
	};
	return port2;
}
