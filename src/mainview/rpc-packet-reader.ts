async function gunzip(data: ArrayBuffer): Promise<string> {
	return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

/**
 * Hands packets on in the order they arrived. A large one comes as a gzip binary frame and unpacks asynchronously, so
 * the packets behind it wait: a push applied before the older answer it follows would be overwritten by that answer.
 * `onUnreadable` must fail the requests in flight: nobody can tell which of them the broken packet answered.
 */
export function createPacketReader(handle: (text: string) => void, onUnreadable: (error: unknown) => void): (data: unknown) => void {
	let tail: Promise<void> | null = null;
	return (data) => {
		if (!tail && !(data instanceof ArrayBuffer)) return handle(String(data));
		const text = data instanceof ArrayBuffer ? gunzip(data) : Promise.resolve(String(data));
		// allSettled, not all: a packet that fails to unpack must still wait for the one before it.
		const next: Promise<void> = Promise.allSettled([text, tail])
			.then(([packet]) => (packet.status === "fulfilled" ? handle(packet.value) : onUnreadable(packet.reason)))
			.finally(() => { if (tail === next) tail = null; });
		tail = next;
	};
}
