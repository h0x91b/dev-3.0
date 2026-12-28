/**
 * Two devices with the sidecar a build ships, on a private DHT of this machine:
 *   bun scripts/smoke-mesh.ts [mesh directory, default dist/mesh]
 * They must find each other, prove the group, talk both ways, survive a killed sidecar, and leave no process behind.
 * Then again with every direct connection cut: they must meet through a tunnel (a local stand-in, never Cloudflare), lose
 * no message and repeat none when it breaks and comes back at another address,
 * and through a third machine that both of them reach.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { connect, createServer, type Server, type Socket } from "node:net";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const step = (text: string) => console.log(`[smoke-mesh] ${Math.round(performance.now())} ms: ${text}`);
// A hung child must fail the run with its last step on the screen, not eat the job's whole time.
setTimeout(() => {
	console.error("[smoke-mesh] hung");
	process.exit(1);
}, 180_000);

const home = mkdtempSync(join(tmpdir(), "dev3-mesh-smoke-"));
process.env.DEV3_HOME = home;

const { devicePublicKey } = await import("../src/bun/mesh/device-key");
const { DeviceMesh } = await import("../src/bun/mesh/device-mesh");
const { findSidecar, SidecarTransport } = await import("../src/bun/mesh/sidecar-transport");
const { dial } = await import("../src/bun/mesh/tunnel-client");
const { listen } = await import("../src/bun/mesh/tunnel-socket");

const files = findSidecar(resolve(process.argv[2] ?? "dist/mesh"));
assert.ok(files, "no sidecar: run bun scripts/build-mesh-sidecar.ts first");

// The runtime as npm ships it: a signed one refuses the addons in node_modules.
const runtime = resolve(import.meta.dir, `../node_modules/bare-runtime-${process.platform}-${process.arch}/bin`, basename(files.runtime));
if (process.platform !== "win32") chmodSync(runtime, 0o755);
const dht = Bun.spawn([runtime, "scripts/mesh-testnet.js"], { cwd: resolve(import.meta.dir, ".."), stdin: "pipe", stdout: "pipe", stderr: "inherit" });
step("waiting for the test network");
const { value } = await dht.stdout.getReader().read();
const bootstrap = JSON.parse(new TextDecoder().decode(value));

step(`test network at ${JSON.stringify(bootstrap)}`);

const groupSecret = randomBytes(32);
class NoDirectWay extends SidecarTransport {
	/** Reached directly all the same. */
	readonly near = new Set<string>();
	override start(...[input, events]: Parameters<InstanceType<typeof SidecarTransport>["start"]>): void {
		super.start(input, {
			...events,
			opened: (connection) => {
				if (connection.raw !== null || this.near.has(connection.key)) return events.opened(connection);
				this.close(connection.conn);
				events.attempt(connection.key, { state: "failed", code: "HOLEPUNCH_ABORTED" });
			},
		});
	}
}
/** Like a Quick Tunnel: an address of its own that passes bytes on, and another one each time it is opened. */
class LocalTunnel {
	opened = 0;
	private server: Server | null = null;
	private readonly sockets = new Set<Socket>();
	problem() { return null; }
	open(target: number) {
		this.opened += 1;
		this.server = createServer((from) => {
			const to = connect(target, "127.0.0.1");
			for (const [socket, other] of [[from, to], [to, from]]) {
				this.sockets.add(socket);
				socket.on("error", () => {});
				socket.on("close", () => (this.sockets.delete(socket), other.destroy()));
			}
			from.pipe(to).pipe(from);
		}).listen(0, "127.0.0.1");
	}
	url() {
		const address = this.server?.address();
		return address && typeof address === "object" ? `ws://127.0.0.1:${address.port}` : null;
	}
	failed() { return this.server === null; }
	close() {
		this.server?.close();
		this.server = null;
		for (const socket of this.sockets) socket.destroy();
	}
	accepts() { return true; }
}
const device = (name: string, helpNetwork: boolean, { tunnelOnly = false, forward = false, near = [] as string[] } = {}) => {
	const deviceSeed = randomBytes(32);
	const deviceKey = devicePublicKey(deviceSeed);
	const transport = new (tunnelOnly || near.length ? NoDirectWay : SidecarTransport)(files);
	for (const id of near) (transport as NoDirectWay).near.add(id);
	const heard: unknown[] = [];
	const tunnel = new LocalTunnel();
	const info = { name, platform: process.platform as "linux", arch: process.arch, version: "0.0.0-smoke" };
	const mesh = new DeviceMesh({ groupSecret, deviceSeed, deviceKey, info, known: [], helpNetwork, transport, bootstrap, tunnel: { allowed: tunnelOnly && helpNetwork, opener: tunnel, listen, dial }, forward });
	mesh.on("message", (_from, payload) => heard.push(payload));
	return { id: deviceKey.toString("hex"), mesh, transport, heard, tunnel };
};
const until = async (what: string, test: () => boolean, ms = 60_000) => {
	const from = performance.now();
	while (!test()) {
		if (performance.now() - from > ms) throw new Error(`never: ${what}`);
		await Bun.sleep(20);
	}
	return Math.round(performance.now() - from);
};
const alive = (pid: number) => {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
};

const a = device("Alpha", true);
const b = device("Beta", false);
const c = device("Gamma", true, { tunnelOnly: true });
const d = device("Delta", false, { tunnelOnly: true });
const middle = device("Middle", true, { forward: true });
const e = device("Epsilon", false, { near: [middle.id] });
const f = device("Zeta", false, { near: [middle.id] });
const all = [a, b, c, d, middle, e, f];
const sees = (from: typeof a, to: typeof a) => from.mesh.getDevices().find(({ id }) => id === to.id)?.state === "connected";
try {
	a.mesh.start();
	b.mesh.start();
	const met = await until("both connected", () => sees(a, b) && sees(b, a));
	step(`met in ${met} ms`);
	assert.equal(await a.mesh.send(b.id, { text: "hello from Alpha" }), "delivered");
	assert.equal(await b.mesh.send(a.id, { text: "hello from Beta" }), "delivered");
	assert.deepEqual([a.heard, b.heard], [[{ text: "hello from Beta" }], [{ text: "hello from Alpha" }]]);
	const latency = await a.mesh.ping(b.id);
	assert.ok(latency !== null);

	step("killing the sidecar of Alpha");
	const killed = a.transport.pid as number;
	process.kill(killed, "SIGKILL");
	await until("Alpha notices its dead sidecar", () => !sees(a, b));
	const back = await until("connected again", () => a.transport.pid !== killed && sees(a, b) && sees(b, a));
	assert.equal(await a.mesh.send(b.id, { text: "again" }), "delivered");

	step("stopping both");
	const pids = [a.transport.pid, b.transport.pid] as number[];
	await Promise.all([a.mesh.stop(), b.mesh.stop()]);
	await until("no sidecar left", () => !pids.some(alive), 10_000);

	step("no direct way");
	c.mesh.start();
	d.mesh.start();
	const tunnelled = await until("both connected through a tunnel", () => sees(c, d) && sees(d, c), 90_000);
	assert.deepEqual([c, d].map(({ mesh }) => mesh.getDevices()[0].route), ["cloudflare", "cloudflare"]);
	const big = "x".repeat(40_000);
	for (let i = 0; i < 40; i++) assert.equal(await c.mesh.send(d.id, { text: big }), "delivered");
	assert.equal(d.heard.length, 40);
	step(`met through a tunnel in ${tunnelled} ms`);
	d.heard.length = 0;
	const before = c.tunnel.url();
	const outcomes: Promise<string>[] = [];
	for (let i = 0; i < 100; i++) {
		outcomes.push(c.mesh.send(d.id, { i, text: big }, { safeToRepeat: true, timeoutMs: 90_000 }));
		if (i === 50) c.tunnel.close();
		await Bun.sleep(20);
	}
	assert.deepEqual([...new Set(await Promise.all(outcomes))], ["delivered"]);
	assert.deepEqual(d.heard.map((message) => (message as { i: number }).i), Array.from({ length: 100 }, (_, i) => i));
	assert.notEqual(c.tunnel.url(), before);
	assert.equal(c.tunnel.opened, 2);
	step("the tunnel broke and came back at another address: 100 of 100 messages, once each and in order");
	c.mesh.allowTunnel(false);
	await until("the tunnel is closed", () => !sees(c, d) && !sees(d, c), 10_000);
	await Promise.all([c.mesh.stop(), d.mesh.stop()]);

	step("no direct way, but a third machine");
	for (const { mesh } of [middle, e, f]) mesh.start();
	const forwarded = await until("both connected through the third", () => sees(e, f) && sees(f, e), 60_000);
	const route = e.mesh.getDevices().find(({ id }) => id === f.id);
	assert.deepEqual([route?.route, route?.via], ["member", middle.id]);
	for (let i = 0; i < 40; i++) assert.equal(await e.mesh.send(f.id, { text: big }), "delivered");
	assert.ok(middle.mesh.getForward().bytes > 40 * big.length);
	assert.equal(middle.heard.length, 0);
	step(`met through a third machine in ${forwarded} ms`);
	middle.mesh.allowForward(false);
	await until("nothing passed on any more", () => !sees(e, f) && !sees(f, e), 10_000);
	assert.ok(sees(e, middle));
	console.log(`[smoke-mesh] ok on ${process.platform}-${process.arch}: met in ${met} ms, ping ${latency} ms, back ${back} ms after a killed sidecar`);
} catch (error) {
	console.error("[smoke-mesh] failed", error, a.mesh.getNetwork(), a.mesh.getDevices(), b.mesh.getNetwork(), b.mesh.getDevices(), ...[c, d, middle, e, f].map(({ mesh }) => mesh.getDevices()));
	process.exitCode = 1;
} finally {
	await Promise.all(all.map(({ mesh }) => mesh.stop()));
	dht.kill("SIGKILL");
	await dht.exited;
	rmSync(home, { recursive: true, force: true });
}
process.exit(process.exitCode ?? 0);
