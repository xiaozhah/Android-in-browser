// A tunnel (serve.mjs --public) may unpack compressed files on the way, and send six times as much. There they come
// as plain data with "X-Packed", and the page unpacks them.

export async function unpacked(r: Response): Promise<Uint8Array<ArrayBuffer>> {
	const how = r.headers.get("X-Packed");
	return new Uint8Array(await (how ? new Response(r.body!.pipeThrough(new DecompressionStream(how as CompressionFormat))) : r).arrayBuffer());
}
