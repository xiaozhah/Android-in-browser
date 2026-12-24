// Passes on a part of the system image from wasmdroid's public release, which browsers may not read directly:
// GET /image/FROM-TO. The CDN keeps every part, so GitHub is asked once for each.
const IMAGE = "https://github.com/Aditya1404Sal/wasmdroid/releases/download/v0.0.1/android-25b3694716302df8.erofs";
const SIZE = 983195648, MOST = 256 * 1024;
let link = { url: "", at: 0 };

async function direct(fresh) {
	if (fresh || Date.now() - link.at > 240_000) {
		const r = await fetch(IMAGE, { redirect: "manual" });
		const url = r.headers.get("location");
		if (!url) throw new Error(`GitHub answered ${r.status}`);
		link = { url, at: Date.now() };
	}
	return link.url;
}

export async function GET(request) {
	const [, from, to] = /^(\d{1,9})-(\d{1,9})$/.exec(new URL(request.url).searchParams.get("part") ?? "") ?? [];
	const fail = (status, text) => new Response(text, { status, headers: { "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "same-origin" } });
	// Only the parts the page asks for: whole 256 KiB pieces (the last one shorter).
	if (!to || +from % MOST || +to !== Math.min(+from + MOST, SIZE)) return fail(400, "no such part");
	try {
		for (const fresh of [false, true]) {
			const r = await fetch(await direct(fresh), { headers: { Range: `bytes=${from}-${+to - 1}` } });
			if (r.status !== 206) {
				await r.body?.cancel();
				continue;
			}
			return new Response(await r.arrayBuffer(), { headers: {
				"Content-Type": "application/octet-stream",
				"Cache-Control": "public, max-age=31536000, immutable",
				"CDN-Cache-Control": "public, s-maxage=31536000, immutable",
				"Cross-Origin-Resource-Policy": "same-origin",
			} });
		}
		return fail(502, "the release did not answer");
	} catch (e) {
		return fail(502, e.message);
	}
}
