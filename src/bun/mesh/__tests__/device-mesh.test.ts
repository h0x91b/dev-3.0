import { randomBytes } from "node:crypto";
import { devicePublicKey } from "../device-key";
import { DeviceMesh } from "../device-mesh";
import { encodeFrame } from "../framing";
import { MESSAGE_FRAME_LIMIT } from "../messages";
import { MemoryNetwork } from "./memory-network";

const secret = randomBytes(32);
const noTunnel = {
	allowed: false,
	opener: { problem: () => null, open() {}, url: () => null, failed: () => false, close() {}, accepts: () => false },
	listen: () => ({ port: 0, path: "/", stop() {} }),
	dial() {},
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function device(network: MemoryNetwork, name: string, groupSecret: Uint8Array = secret) {
	const deviceSeed = randomBytes(32);
	const deviceKey = devicePublicKey(deviceSeed);
	const transport = network.join(deviceKey);
	const mesh = new DeviceMesh({ groupSecret, deviceSeed, deviceKey, info: { name, platform: "linux", arch: "x64", version: "1.0.0" }, known: [], helpNetwork: true, transport, tunnel: noTunnel, forward: false });
	const heard: unknown[] = [];
	mesh.on("message", (_from, payload) => heard.push(payload));
	mesh.start();
	return { id: deviceKey.toString("hex"), mesh, transport, heard };
}

describe("DeviceMesh", () => {
	const running: DeviceMesh[] = [];
	const pair = async (network: MemoryNetwork, theirSecret?: Uint8Array, name = "Beta") => {
		const [a, b] = [device(network, "Alpha"), device(network, name, theirSecret)];
		running.push(a.mesh, b.mesh);
		network.connect(a.transport, b.transport);
		await settle();
		return { a, b };
	};
	afterEach(() => Promise.all(running.splice(0).map((mesh) => mesh.stop())));

	it("introduces two devices of a group, and the name arrives as harmless text", async () => {
		const { a, b } = await pair(new MemoryNetwork(), undefined, `B\u202Eeta\n${"x".repeat(500)}`);
		expect(a.mesh.getDevices()).toMatchObject([{ id: b.id, state: "connected", version: "1.0.0" }]);
		expect(a.mesh.getDevices()[0].name).toMatch(/^Beta x{59}$/);
		expect(await a.mesh.send(b.id, { text: "hi" })).toBe("delivered");
		expect(b.heard).toEqual([{ text: "hi" }]);
	});

	it("shows and hears nothing of a device with another secret", async () => {
		const { a, b } = await pair(new MemoryNetwork(), randomBytes(32));
		expect([a.transport.ends.size, b.transport.ends.size]).toEqual([0, 0]);
		expect([...a.mesh.getDevices(), ...b.mesh.getDevices()]).toEqual([]);
	});

	it("closes the connection on a frame over the limit, before its body arrives", async () => {
		const { a, b } = await pair(new MemoryNetwork());
		const header = Buffer.alloc(4);
		header.writeUInt32BE(MESSAGE_FRAME_LIMIT + 1);
		b.transport.send([...b.transport.ends.keys()][0], header);
		await settle();
		expect(a.mesh.getDevices()[0].state).toBe("offline");
	});

	it("calls a lost confirmation unknown, and repeats only what may be repeated, processed once", async () => {
		const network = new MemoryNetwork();
		const { a, b } = await pair(network);
		network.tamper = (bytes) => (bytes.includes('"type":"ack"') ? null : bytes);
		const outcome = a.mesh.send(b.id, "once");
		await settle();
		a.transport.closeAll();
		expect(await outcome).toBe("unknown");

		network.connect(a.transport, b.transport);
		await settle();
		const repeated = a.mesh.send(b.id, "repeat me", { safeToRepeat: true });
		await settle();
		network.tamper = (bytes) => bytes;
		a.transport.closeAll();
		network.connect(a.transport, b.transport);
		expect(await repeated).toBe("delivered");
		expect(b.heard).toEqual(["once", "repeat me"]);
	});

	it("keeps the order of what may be repeated over a full queue and a new connection", async () => {
		const network = new MemoryNetwork();
		const { a, b } = await pair(network);
		const send = a.transport.send.bind(a.transport);
		let tries = 0;
		a.transport.send = (conn, bytes) => (!Buffer.from(bytes).includes('"type":"event"') || ++tries % 30 !== 0) && send(conn, bytes);
		const outcomes = Array.from({ length: 400 }, (_, i) => a.mesh.send(b.id, i, { safeToRepeat: true }));
		expect(await a.mesh.send(b.id, "x".repeat(MESSAGE_FRAME_LIMIT), { safeToRepeat: true })).toBe("not-sent");
		await settle();
		a.transport.closeAll();
		outcomes.push(a.mesh.send(b.id, 400, { safeToRepeat: true }));
		network.connect(a.transport, b.transport);
		expect(new Set(await Promise.all(outcomes))).toEqual(new Set(["delivered"]));
		expect(b.heard).toEqual(Array.from({ length: 401 }, (_, i) => i));
	});

	it("does not confirm the repetition of an event it failed to process", async () => {
		const network = new MemoryNetwork();
		const { a, b } = await pair(network);
		let tries = 0;
		b.mesh.on("message", () => {
			if (++tries === 1) throw new Error("disk full");
		});
		const outcome = a.mesh.send(b.id, "important", { safeToRepeat: true });
		await settle();
		network.connect(a.transport, b.transport);
		expect(await outcome).toBe("delivered");
		expect(tries).toBe(2);
	});

	it("answers no request nobody registered, and passes on no error text", async () => {
		const { a, b } = await pair(new MemoryNetwork());
		await expect(a.mesh.request(b.id, "files.read", { path: "/etc/passwd" })).rejects.toMatchObject({ code: "unsupported" });
		b.mesh.handle("fails", async () => {
			throw new Error("/Users/somebody/secret");
		});
		await expect(a.mesh.request(b.id, "fails", null)).rejects.toMatchObject({ code: "failed", message: "The device refused the request" });
	});

	it("keeps one connection when both opened a tunnel to the other, and moves to a direct one", async () => {
		const network = new MemoryNetwork();
		const [a, b] = [device(network, "Alpha"), device(network, "Beta")];
		running.push(a.mesh, b.mesh);
		network.connect(a.transport, b.transport, 1);
		network.connect(b.transport, a.transport, 2);
		await settle();
		expect([a.transport.ends.size, b.transport.ends.size]).toEqual([1, 1]);
		expect(await a.mesh.send(b.id, "through the tunnel")).toBe("delivered");
		expect(a.mesh.getDevices()[0].route).toBe("cloudflare");

		network.connect(a.transport, b.transport);
		await settle();
		expect([a.mesh.getDevices()[0].route, b.mesh.getDevices()[0].route]).toEqual(["direct", "direct"]);
	});

	it("goes on looking for a new device while every known one is connected", async () => {
		vi.useFakeTimers();
		const network = new MemoryNetwork();
		const [a, b] = [device(network, "Alpha"), device(network, "Beta")];
		running.push(a.mesh, b.mesh);
		network.connect(a.transport, b.transport);
		const refresh = vi.spyOn(a.transport, "refresh");
		await vi.advanceTimersByTimeAsync(60_000);
		expect(a.mesh.getDevices()[0].route).toBe("direct");
		expect(refresh.mock.calls.length).toBeGreaterThanOrEqual(3);
		vi.useRealTimers();
	});

	it("drops what comes before a hello and what no dev3 would send", async () => {
		const { a, b } = await pair(new MemoryNetwork());
		b.transport.send([...b.transport.ends.keys()][0], encodeFrame(Buffer.from('{"id":"x","type":"run"}')));
		await settle();
		expect(a.heard).toEqual([]);
		expect(a.mesh.getDevices()[0].state).toBe("offline");
	});
});
