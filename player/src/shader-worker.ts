// Compiles a list of programs, four at a time. Asking for a status before the program is done would hold up every other context of the browser as well (shaders.ts).
import type { Program } from "./shaders.ts";

onmessage = async (e: MessageEvent<string>) => {
	const t0 = performance.now(), r = await fetch(e.data);
	const list: Program[] = r.ok ? await r.json() : [], gl = list.length ? new OffscreenCanvas(1, 1).getContext("webgl2") : null;
	if (!gl) return postMessage(undefined);
	// What virglrenderer's context turns on: a shader's #extension lines need it.
	for (const x of gl.getSupportedExtensions() ?? []) gl.getExtension(x);
	const parallel = gl.getExtension("KHR_parallel_shader_compile"), next = list.values();
	const run = async () => {
		for (const sources of next) {
			const p = gl.createProgram();
			sources.forEach((s, i) => {
				const x = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER)!;
				gl.shaderSource(x, s);
				gl.compileShader(x);
				gl.attachShader(p, x);
			});
			gl.linkProgram(p);
			gl.flush();
			while (parallel && !gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR)) await new Promise((done) => setTimeout(done, 4));
			gl.getProgramParameter(p, gl.LINK_STATUS);
		}
	};
	await Promise.all([run(), run(), run(), run()]);
	gl.getExtension("WEBGL_lose_context")?.loseContext();
	postMessage({ programs: list.length, ms: Math.round(performance.now() - t0) });
};
