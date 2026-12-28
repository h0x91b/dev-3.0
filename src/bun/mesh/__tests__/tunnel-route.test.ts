import { createHash, randomBytes } from "node:crypto";
import { type AddressInfo, createServer } from "node:net";
import { MemoryNetwork } from "./memory-network";
import { RawStreams } from "../raw-streams";
import { dial as realDial } from "../tunnel-client";
import { TunnelRecords } from "../tunnel-record";
import { TunnelRoute } from "../tunnel-route";

const [OWN, OTHER] = ["1", "2"].map((digit) => digit.repeat(64));
const ADDRESS = "wss://somewhere.example/secret";

function route(allowed: boolean, groupSecret = randomBytes(32)) {
	const transport = new MemoryNetwork().join(randomBytes(32));
	const open = vi.fn();
	const close = vi.fn();
	const dial = vi.fn();
	const opener = { problem: () => null, open, url: () => "wss://mine.example", failed: () => false, close, accepts: (url: string) => url === ADDRESS };
	return { open, close, dial, transport, route: new TunnelRoute({ deviceId: OWN, groupSecret, transport, raws: new RawStreams(transport), allowed, opener, listen: () => ({ port: 7, path: "/p", stop() {} }), dial }) };
}

it("opens a tunnel only where the person allowed it, and only for a device that is there", () => {
	const denied = route(false);
	denied.route.tick({ online: true, unreachable: [OTHER], missing: [OTHER] });
	expect(denied.open).not.toHaveBeenCalled();

	const allowed = route(true);
	allowed.route.tick({ online: true, unreachable: [], missing: [OTHER] });
	expect(allowed.open).not.toHaveBeenCalled();
	allowed.route.tick({ online: true, unreachable: [OTHER], missing: [OTHER] });
	expect(allowed.open).toHaveBeenCalledExactlyOnceWith(7);
	allowed.route.allow(false);
	expect(allowed.close).toHaveBeenCalledOnce();
});

it("dials only an address its own group wrote for that device", () => {
	const secret = randomBytes(32);
	const records = new TunnelRecords(secret);
	const { route: asking, dial } = route(false, secret);
	asking.tick({ online: true, unreachable: [], missing: [OTHER] });
	const key = records.key(OTHER);
	asking.record(key, new TunnelRecords(randomBytes(32)).seal(OTHER, ADDRESS));
	asking.record(key, records.seal(OWN, ADDRESS));
	asking.record(key, records.seal(OTHER, "wss://192.168.1.1/admin"));
	expect(dial).not.toHaveBeenCalled();
	// An address nobody can dial hurts only itself.
	dial.mockImplementationOnce(() => { throw new TypeError("Invalid URL"); });
	asking.record(key, records.seal(OTHER, ADDRESS));
	asking.record(key, records.seal(OTHER, ADDRESS));
	expect(dial).toHaveBeenCalledTimes(2);
});

it("closes a tunnel nobody needs, also while there is no network", () => {
	vi.useFakeTimers();
	const { route: open, close } = route(true);
	open.tick({ online: true, unreachable: [OTHER], missing: [OTHER] });
	vi.advanceTimersByTime(16 * 60_000);
	open.tick({ online: false, unreachable: [], missing: [OTHER] });
	expect(close).toHaveBeenCalledOnce();
	vi.useRealTimers();
});

it("hangs up on an oversized message by its header, before the body fills the memory", async () => {
	const server = createServer((socket) => {
		socket.once("data", (request) => {
			const key = /Sec-WebSocket-Key: (.+)\r\n/.exec(request.toString())?.[1];
			const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
			socket.write(`HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
			socket.write(Buffer.from([0x82, 127, 0, 0, 0, 0, 0x40, 0, 0, 0]));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const data = vi.fn();
	await new Promise<void>((closed) => realDial(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/`, () => ({ data, closed }), closed));
	expect(data).not.toHaveBeenCalled();
	server.close();
});
