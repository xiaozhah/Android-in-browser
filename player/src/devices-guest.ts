// The program inside Android that takes what the page knows of its device (android/Devices.java, compiled by
// .github/workflows/devices.yml to site/devices.dex). Lines both ways.
import type { WorkerKernel } from "../../js/core/worker-host.ts";

export interface Guest {
	/** One line for the program. Lines sent while the last ones are on their way go together. */
	send(line: string): void;
	/** Ends the program: Android's sensors are its own again. */
	stop(): void;
	/** Settles when the program has ended. */
	ended: Promise<void>;
}

/** Android's environment, which vm.exec's shell has not. (unkernel's web/src/android-device.ts has it too, and all of its page with it.) */
const ENV = `while read -r e k v; do [ "$e" = export ] && export "$k=$v"; done < /data/system/environ/classpath
export ANDROID_DATA=/data ANDROID_ROOT=/system ANDROID_ART_ROOT=/apex/com.android.art ANDROID_I18N_ROOT=/apex/com.android.i18n ANDROID_TZDATA_ROOT=/apex/com.android.tzdata ANDROID_STORAGE=/storage`;
const DEX = "/data/local/tmp/devices.dex";

/** Starts the program; hear(kind, words) gets each line it says. */
export async function startGuest(vm: WorkerKernel, hear: (kind: string, words: string[]) => void): Promise<Guest> {
	const dex = new Uint8Array(await (await fetch("/devices.dex")).arrayBuffer());
	const put = await vm.exec("sh", ["-c", `cat > ${DEX}`], { user: 0, input: dex });
	if (put.exitCode !== 0) throw new Error(`devices.dex: ${put.stderr}`);
	const p = await vm.spawn("sh", ["-c", `${ENV}
dumpsys sensorservice data_injection root >/dev/null
CLASSPATH=${DEX} exec app_process /system/bin --nice-name=page-devices Devices`], { pty: false, user: 0 });
	void p.stderr.pipeTo(new WritableStream({ write() {} })).catch(() => {});
	const text = new TextDecoder();
	let part = "";
	const ended = p.stdout.pipeTo(new WritableStream({
		write(b) {
			part += text.decode(b, { stream: true });
			for (let i; (i = part.indexOf("\n")) >= 0; part = part.slice(i + 1)) {
				const [kind, ...words] = part.slice(0, i).split(" ");
				hear(kind!, words);
			}
		},
	})).catch(() => {});
	const out = p.stdin.getWriter();
	let queue = "", busy = false;
	const flush = async () => {
		if (busy) return;
		busy = true;
		try {
			for (let q; (q = queue); ) {
				queue = "";
				await out.write(q);
			}
		} catch { /* it has ended */ }
		busy = false;
	};
	return {
		send(line) {
			queue += `${line}\n`;
			void flush();
		},
		stop: () => void out.close().catch(() => {}),
		ended,
	};
}
