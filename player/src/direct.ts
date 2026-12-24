// Android's internet through the browser's own connection (direct-worker.ts), and through a relay for the rest if the
// visitor has set one (relay.ts).
import type { WorkerKernel } from "../../js/core/worker-host.ts";
import { FILES } from "./http.ts";
import { shell } from "./phone.ts";

/** Android looks an authority up by this name: a hash of the authority's name (openssl x509 -subject_hash_old; tls.ts, CA_NAME). */
const CA_FILE = "dff8ccfb.0";

/**
 * Makes Android trust the phone's own authority. Its list is read-only and seen by each app through its zygote's mounts,
 * so a copy with one more file is laid over it there, and in the programs that already run.
 */
const TRUST = (pem: string) => `
set -e
dir=/data/misc/browser-ca list=/apex/com.android.conscrypt/cacerts
if ! [ "$(cat $list/${CA_FILE} 2>/dev/null)" = '${pem}' ]; then
	mkdir -p $dir
	[ -e $list/${CA_FILE} ] || cp $list/* $dir/
	echo '${pem}' > $dir/${CA_FILE}
	chown -R 0:0 $dir; chmod 755 $dir; chmod 644 $dir/*
	chcon -R u:object_r:system_security_cacerts_file:s0 $dir 2>/dev/null || true
fi
# One look at all programs, then once for each set of mounts.
cd /proc
for p in $(ls -l [0-9]*/ns/mnt 2>/dev/null | sed -n 's,.* \\([0-9]*\\)/ns/mnt -> \\(.*\\)$,\\2 \\1,p' | sort -u -k1,1 | cut -d' ' -f2); do
	nsenter --mount=$p/ns/mnt -- sh -c "[ -e $list/${CA_FILE} ] || mount --bind $dir $list" 2>/dev/null || true
done
# Fennec has a list of its own, and takes the visitor's authorities along when told to.
[ -e /data/misc/user/0/cacerts-added/${CA_FILE} ] && cmp -s $dir/${CA_FILE} /data/misc/user/0/cacerts-added/${CA_FILE} || {
mkdir -p /data/misc/user/0/cacerts-added
cp $dir/${CA_FILE} /data/misc/user/0/cacerts-added/
chown -R 1000:1000 /data/misc/user/0/cacerts-added; chmod 755 /data/misc/user/0/cacerts-added; chmod 644 /data/misc/user/0/cacerts-added/*
}
[ -e /data/local/tmp/org.mozilla.fennec_fdroid-geckoview-config.yaml ] || {
printf 'prefs:\\n  security.enterprise_roots.enabled: true\\n' > /data/local/tmp/org.mozilla.fennec_fdroid-geckoview-config.yaml
chmod 644 /data/local/tmp/org.mozilla.fennec_fdroid-geckoview-config.yaml
am set-debug-app --persistent org.mozilla.fennec_fdroid
}
ls $list/${CA_FILE}`;

/**
 * A page that this page may not read, the browser itself can show: a link to it lies over the phone for a while. It is
 * for the visitor to follow, as Android's programs must not open pages by themselves.
 */
function offer(address: string): void {
	const url = new URL(address);
	document.querySelector("#outside")?.remove();
	const a = document.createElement("a");
	a.id = "outside";
	a.href = url.href;
	a.target = "_blank";
	a.rel = "noopener noreferrer";
	a.textContent = `Open ${url.hostname} in your browser`;
	a.style.cssText = "position:fixed;left:50%;bottom:calc(72px + env(safe-area-inset-bottom));transform:translateX(-50%);max-width:86vw;box-sizing:border-box;padding:14px 22px;border-radius:26px;background:#1b5e43;color:#fff;font:600 16px system-ui;text-decoration:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 4px 16px #0006;z-index:9";
	a.onclick = () => setTimeout(() => a.remove());
	document.body.append(a);
	setTimeout(() => a.remove(), 15000);
}

let network: Worker | undefined;

/** Installs an app from a file of the visitor's (an .apk), which goes to Android piece by piece. Returns what Android says. */
export async function install(vm: WorkerKernel, file: Blob): Promise<string> {
	if (!network) throw new Error("the phone has no network yet");
	const name = crypto.randomUUID();
	network.postMessage({ name, file });
	return shell(vm, `curl -sSf --noproxy '*' http://${FILES}/${name} | pm install -r -S ${file.size} 2>&1`, 600000);
}

export async function useBrowser(vm: WorkerKernel, relay: string | MessagePort = "", log?: (line: string) => void): Promise<void> {
	const worker = new Worker(new URL("./direct-worker.ts", import.meta.url), { type: "module", name: "network" });
	const { port1, port2 } = new MessageChannel();
	const ca = await new Promise<Uint8Array>((ok, fail) => {
		worker.onmessage = ({ data }) => data.ca ? ok(data.ca) : data.url ? offer(data.url) : log?.(data.line);
		worker.onerror = (e) => fail(new Error(e.message || "the network's worker did not start"));
		worker.postMessage({ port: port1, log: !!log, relay }, typeof relay === "string" ? [port1] : [port1, relay]);
	});
	const base64 = btoa(String.fromCharCode(...ca)).replace(/.{64}(?=.)/g, "$&\n");
	const said = await shell(vm, TRUST(`-----BEGIN CERTIFICATE-----\n${base64}\n-----END CERTIFICATE-----`));
	if (!said.endsWith(CA_FILE)) log?.(`certificate: ${said}`);
	await vm.netUse({ port: port2 });
	network = worker;
}
