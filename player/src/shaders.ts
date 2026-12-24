// Shaders ahead of time. A browser compiles a program when Android first draws with it, and the page stands still
// meanwhile: up to 0.7 s for a blur, some 3 s in all in the first minute. The usual programs are therefore recorded with
// the phone's trace (record() in main.ts) and compiled in a worker's own WebGL context while the machine still loads: the
// system's compiler keeps what it made, and gives it to the renderer's context too.

/** A program: its shaders' sources, the vertex shader first. */
export type Program = string[];

/** Notes every program that is linked on this page from now on, in order (for a recording). */
export function watchPrograms(): () => Program[] {
	const P = WebGL2RenderingContext.prototype, source = new WeakMap<WebGLShader, string>(), of = new WeakMap<WebGLProgram, WebGLShader[]>();
	const { shaderSource, attachShader, linkProgram } = P, seen = new Map<string, Program>();
	P.shaderSource = function (s, text) {
		source.set(s, text);
		shaderSource.call(this, s, text);
	};
	P.attachShader = function (p, s) {
		of.set(p, [...(of.get(p) ?? []), s]);
		attachShader.call(this, p, s);
	};
	P.linkProgram = function (p) {
		linkProgram.call(this, p);
		const list = (of.get(p) ?? []).map((s) => source.get(s)!).sort((a, b) => +b.includes("gl_Position") - +a.includes("gl_Position"));
		seen.set(JSON.stringify(list), list);
	};
	return () => [...seen.values()];
}

/** Compiles the programs of the list at `url` in a worker; resolves when all are done, or cannot be. */
export function warmPrograms(url: string): Promise<{ programs: number; ms: number } | undefined> {
	return new Promise((done) => {
		const w = new Worker(new URL("./shader-worker.ts", import.meta.url), { type: "module", name: "shaders" });
		const end = (r?: { programs: number; ms: number }) => {
			w.terminate();
			done(r);
		};
		w.onmessage = (e) => end(e.data);
		w.onerror = () => end();
		w.postMessage(url);
	});
}
