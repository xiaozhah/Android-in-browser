// The profiler's clock (?profile, a developer's option): js/node/sampler.ts as a web worker. It asks every CPU for a
// sample of where it is, `periodMs` apart.
import type { SamplerHandle, SamplerInit } from "../../js/core/profile.ts";

const CODE = `onmessage = ({ data: d }) => {
	const mem = new Int32Array(d.buffer), ctl = new Int32Array(d.ctl), n = d.cpus, bit = 1 << d.bit;
	for (let next = performance.now();;) {
		next = Math.max(next + d.periodMs, performance.now() - 50 * d.periodMs);
		Atomics.wait(ctl, 0, 0, Math.max(0, next - performance.now()));
		if (Atomics.load(ctl, 0)) break;
		for (let c = 0; c < n; c++) {
			const w = c === 0 ? d.irq0 : Atomics.load(mem, (d.words >> 2) + c) >>> 0;
			if (!w) continue;
			Atomics.add(ctl, 1 + c, 1);
			if (Atomics.or(mem, w >> 2, bit) & bit) Atomics.add(ctl, 1 + n + c, 1);
		}
	}
	close();
};`;

export function spawnSampler(init: SamplerInit): SamplerHandle {
	const url = URL.createObjectURL(new Blob([CODE], { type: "text/javascript" }));
	const w = new Worker(url);
	w.postMessage(init);
	return {
		stop() {
			const ctl = new Int32Array(init.ctl);
			Atomics.store(ctl, 0, 1);
			Atomics.notify(ctl, 0);
			URL.revokeObjectURL(url);
		},
	};
}
