// What Android's apps use of the device, without a part of Android's own to tell: its log names the app in front, and
// while that is not the home screen, the services' reports are read every few seconds (0.1 s of one CPU each time).
import type { WorkerKernel } from "../../js/core/worker-host.ts";
import { shell } from "./phone.ts";

export interface Uses { motion: boolean; location: boolean; awake: boolean }

/** Calls front(component) for each app that comes to the front, and uses() when what the apps use has changed. */
export function watch(vm: WorkerKernel, front: (component: string) => void, uses: (u: Uses) => void, share: (line: string) => void): void {
	let app = "", last = "", timer: ReturnType<typeof setTimeout> | undefined;
	const look = async () => {
		clearTimeout(timer);
		timer = undefined;
		if (!document.hidden) {
			const u = parse(await shell(vm, `dumpsys sensorservice | sed -n '/open event connections/,/open direct/p'
echo ----; dumpsys location | grep -E '^ +[0-9]+/.* Request\\['
echo ----; dumpsys power | grep -E '^ +SCREEN_[A-Z]+_WAKE_LOCK'`));
			if (JSON.stringify(u) !== last) uses(u);
			last = JSON.stringify(u);
			// At rest nothing needs a look: an app that starts to use something comes to the front first.
			if (/launcher/i.test(app) && !u.motion && !u.location && !u.awake) return;
		}
		timer = setTimeout(again, 2500);
	};
	const again = () => void look().catch(() => { timer = setTimeout(again, 5000); });
	void lines(vm, "logcat -b events,main,system -v brief -T 1 -s wm_set_resumed_activity:I input_focus:I MasterClear:W PageShare:I", (l) => {
		const m = /wm_set_resumed_activity.*?\[\d+,([^,\]]+)/.exec(l);
		if (m && m[1] !== app) {
			front(app = m[1]!);
			clearTimeout(timer);
			timer = setTimeout(again, 700);
		} else if (/Focus entering \w+ GlobalActionsDialog/.test(l)) dispatchEvent(new Event("powermenu"));
		else if (/^.\/MasterClear.*FACTORY RESET/.test(l)) dispatchEvent(new Event("factoryreset"));
		else if (/^.\/PageShare/.test(l)) share(l.slice(l.indexOf(": ") + 2).trim());
	});
	// Whatever was open when the phone was saved.
	void shell(vm, "dumpsys activity activities | grep -m1 -oE 'ResumedActivity: .*' | grep -oE '[a-zA-Z0-9_.]+/[a-zA-Z0-9_.]+'").then((c) => {
		if (c && !app) front(app = c);
		again();
	});
}

/** Runs a program for as long as the phone runs; each line goes to `hear`. */
async function lines(vm: WorkerKernel, script: string, hear: (l: string) => void): Promise<void> {
	const p = await vm.spawn("sh", ["-c", `exec ${script}`], { pty: false, user: 0 });
	void p.stderr.cancel().catch(() => {});
	const text = new TextDecoder();
	let part = "";
	await p.stdout.pipeTo(new WritableStream({
		write(b) {
			part += text.decode(b, { stream: true });
			for (let i; (i = part.indexOf("\n")) >= 0; part = part.slice(i + 1)) hear(part.slice(0, i));
		},
	})).catch(() => {});
}

export function parse(report: string): Uses {
	const [sensors = "", places = "", locks = ""] = report.split("----");
	let who = "", motion = false;
	for (const l of sensors.split("\n")) {
		const client = /^\s*(\S+) \| WakeLockRefCount .*? uid (\d+)/.exec(l), sensor = /^\s*(.+?) 0x[0-9a-f]{8} \|/.exec(l);
		// Android's own readers rest, but for the one that turns the screen.
		if (client) who = client[2] === "1000" && !/Orientation|Rotation/.test(client[1]!) || /systemui/.test(client[1]!) ? "" : client[1]!;
		else if (who && sensor && !/Light|Proximity|Pressure|Temperature|Humidity/.test(sensor[1]!)) motion = true;
	}
	const location = places.split("\n").some((l) => /^ +\d+\//.test(l) && !/^ +(0|1000)\//.test(l) && !/Request\[PASSIVE/.test(l));
	return { motion, location, awake: /SCREEN_/.test(locks) };
}
