// Android's camera is this device's: kwcam (/dev/video0) with a JPEG for each frame, which is what Android's HAL for USB
// cameras reads. The browser asks when an app in Android opens the camera, and its light goes off when the app is done.
// Until there is a picture Android gets black ones: its HAL gives up on a camera that is silent.
import type { CameraChunkSink, CameraFormat, CameraSource } from "../../js/core/camera.ts";
import { requestUserMedia, stopUserMedia } from "../../js/web/user-media.ts";

export function mjpegCamera(log: (l: string) => void): CameraSource {
	let end: (() => void) | undefined;
	return {
		// (what a resumed phone was made with, it has to find again)
		compressed: ["MJPEG"],
		onStream(f, chunks) {
			end?.();
			end = f?.pixelFormat === "MJPEG" && chunks ? run(f, chunks, log) : undefined;
		},
	};
}

function run(f: CameraFormat, chunks: CameraChunkSink, log: (l: string) => void): () => void {
	const canvas = new OffscreenCanvas(f.width, f.height), c = canvas.getContext("2d", { alpha: false })!;
	const video = document.createElement("video");
	video.muted = video.playsInline = true;
	let stream: MediaStream | undefined, over = false, busy = false, sent = 0;
	const timer = setInterval(async () => {
		if (busy) return;
		busy = true;
		try {
			const w = video.videoWidth, h = video.videoHeight;
			if (w && h) {
				// The middle of the picture, in the shape that Android asked for.
				const k = Math.max(f.width / w, f.height / h);
				c.drawImage(video, (f.width - w * k) / 2, (f.height - h * k) / 2, w * k, h * k);
			}
			const b = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
			if (!over && chunks.push(new Uint8Array(await b.arrayBuffer()), true) && !sent++) log(`camera: ${f.width}x${f.height} at ${f.fps}, ${b.size} bytes a frame`);
		} catch (e) {
			log(`camera: ${e}`);
		}
		busy = false;
	}, 1000 / f.fps);
	void requestUserMedia({ video: { width: { ideal: f.width }, height: { ideal: f.height }, frameRate: { ideal: f.fps }, facingMode: { ideal: "environment" } }, audio: false }, "camera").then((r) => {
		if (!("stream" in r)) return log(`camera: ${r.message}`);
		if (over) return stopUserMedia(r.stream);
		video.srcObject = stream = r.stream;
		return video.play();
	}).catch((e) => log(`camera: ${e}`));
	return () => {
		over = true;
		clearInterval(timer);
		stopUserMedia(stream);
		video.srcObject = null;
		log(`camera: off after ${sent} frames`);
	};
}
