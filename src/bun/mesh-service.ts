/**
 * The mesh of this dev3: what is on, which group, and the one running `DeviceMesh`. While it is off, or was never
 * unlocked, nothing here starts a process or opens a socket.
 */
import { mkdirSync } from "node:fs";
import { MESH_TEXT_MAX, MESH_UNAVAILABLE_PREFIX, type MeshTextMessage, type MeshUserAction, type MeshView } from "../shared/mesh";
import { BUILD_VERSION } from "../shared/build-info.generated";
import { acquireRunLock, markDev3HostThread, type RunLock } from "./harness/lock";
import { createLogger } from "./logger";
import { devicePublicKey } from "./mesh/device-key";
import { CloudflareOpener } from "./mesh/cloudflare-opener";
import { DeviceMesh, type KnownDevice } from "./mesh/device-mesh";
import type { SendOutcome } from "./mesh/outbox";
import { formatGroupSecret, newGroupSecret, parseGroupSecret } from "./mesh/group-secret";
import { loadKnownDevices, loadMeshState, MESH_DIR, type MeshState, newMeshState, saveKnownDevices, saveMeshState } from "./mesh/mesh-store";
import { cleanName, cleanText, isRecord } from "./mesh/messages";
import { findSidecar, SidecarTransport } from "./mesh/sidecar-transport";
import type { MeshTransport } from "./mesh/transport";
import { dial } from "./mesh/tunnel-client";
import { listen } from "./mesh/tunnel-socket";
import { getPushMessage } from "./rpc-handlers/shared-pure";

const log = createLogger("mesh");

const MESSAGES_KEPT = 20;
const SAY_WITHIN_MS = 90_000;
const LOCK_RETRY_MS = 15_000;
const PUSH_EVERY_MS = 250;
/** Another dev3 of this computer may have switched the mesh off, or left the group: the one that runs it must notice. */
const REREAD_MS = 3_000;

type TransportFactory = () => MeshTransport | null;

const sidecar: TransportFactory = () => {
	const files = findSidecar();
	return files && new SidecarTransport(files);
};

export class MeshService {
	private mesh: DeviceMesh | null = null;
	private lock: RunLock | null = null;
	private lockTimer: ReturnType<typeof setTimeout> | null = null;
	private rereadTimer: ReturnType<typeof setInterval> | null = null;
	private closed = false;
	private readonly opener = new CloudflareOpener();
	private pushTimer: ReturnType<typeof setTimeout> | null = null;
	private messages: MeshTextMessage[] = [];
	private queue: Promise<unknown> = Promise.resolve();

	constructor(private readonly transport: TransportFactory = sidecar, private readonly rereadMs = REREAD_MS) {}

	/** At boot: brings the mesh up when the person left it on. */
	startIfWanted(): Promise<void> {
		return this.inTurn(() => this.settle());
	}

	/** Null while the closed beta is locked: then no surface may show it. */
	async view(): Promise<MeshView | null> {
		const state = await loadMeshState();
		if (!isUnlocked(state)) return null;
		const current = state ?? newMeshState();
		return {
			availability: this.transport === sidecar && !findSidecar() ? "not-in-build" : this.lockTimer ? "other-dev3" : "ready",
			enabled: current.enabled,
			contribute: current.contribute,
			inGroup: current.groupSecret !== null,
			deviceName: current.deviceName,
			deviceId: state ? devicePublicKey(Buffer.from(state.deviceSeed, "hex")).toString("hex") : "",
			network: this.mesh?.getNetwork() ?? null,
			tunnel: this.mesh?.getTunnel() ?? { allowed: current.tunnel, state: "closed", problem: this.opener.problem(), retryInMinutes: null },
			forward: this.mesh?.getForward() ?? { allowed: current.forward, pairs: 0, bytes: 0 },
			devices: this.mesh?.getDevices() ?? (await loadKnownDevices()).map(({ id, info, firstConnectedAt, lastConnectedAt }) => ({
				id, name: info.name, platform: info.platform, arch: info.arch, version: info.version, state: "offline" as const, firstConnectedAt, lastConnectedAt, latencyMs: null, route: null, via: null,
			})),
			messages: this.messages,
		};
	}

	/** The person's own actions, by the names the CLI uses. */
	async act(action: MeshUserAction, value: string, deviceId: string): Promise<string | null> {
		switch (action) {
			case "unlock": await this.unlock(); return null;
			case "on": await this.setEnabled(true); return null;
			case "off": await this.setEnabled(false); return null;
			case "contribute": await this.setContribute(value === "on"); return null;
			case "tunnel": await this.setTunnel(value === "on"); return null;
			case "forward": await this.setForward(value === "on"); return null;
			case "create": await this.createGroup(); return null;
			case "join": await this.joinGroup(value); return null;
			case "leave": await this.leaveGroup(); return null;
			case "rename": await this.rename(value); return null;
			case "forget": await this.forget(deviceId); return null;
			case "secret": return this.showSecret();
			case "say": return this.say(deviceId, value);
		}
	}

	unlock(): Promise<void> {
		return this.inTurn(async () => {
			await saveMeshState({ ...(await loadMeshState()) ?? newMeshState(), unlocked: true });
			this.push();
		});
	}

	setEnabled(enabled: boolean): Promise<void> {
		return this.change((state) => {
			if (enabled) this.requireTransport();
			return { ...state, enabled };
		});
	}

	setContribute(contribute: boolean): Promise<void> {
		return this.change((state) => ({ ...state, contribute }));
	}

	/** Whether this computer may open a tunnel to itself. Takes effect at once, without a new search for the others. */
	setTunnel(tunnel: boolean): Promise<void> {
		return this.inTurn(async () => {
			await saveMeshState({ ...(await this.unlocked()), tunnel });
			this.mesh?.allowTunnel(tunnel);
			this.push();
		});
	}

	/** Whether this computer passes traffic on between two others of the group. */
	setForward(forward: boolean): Promise<void> {
		return this.inTurn(async () => {
			await saveMeshState({ ...(await this.unlocked()), forward });
			this.mesh?.allowForward(forward);
			this.push();
		});
	}

	rename(name: string): Promise<void> {
		return this.inTurn(async () => {
			const deviceName = cleanName(name);
			if (!deviceName) throw new Error("A device needs a name.");
			await saveMeshState({ ...(await this.unlocked()), deviceName });
			this.mesh?.rename(deviceName);
			this.push();
		});
	}

	createGroup(): Promise<void> {
		return this.enterGroup(newGroupSecret());
	}

	joinGroup(secretText: string): Promise<void> {
		const secret = parseGroupSecret(secretText);
		if (!secret) return Promise.reject(new Error("This is not a complete group secret."));
		return this.enterGroup(secret);
	}

	leaveGroup(): Promise<void> {
		return this.change(async (state) => {
			await saveKnownDevices([]);
			this.messages = [];
			return { ...state, groupSecret: null, enabled: false };
		});
	}

	/** Only for the person who asked to see it. */
	async showSecret(): Promise<string> {
		const { groupSecret } = await this.unlocked();
		if (!groupSecret) throw new Error("This device is in no group.");
		return formatGroupSecret(Buffer.from(groupSecret, "hex"));
	}

	ping(deviceId: string): Promise<number | null> {
		return this.running().ping(deviceId);
	}

	say(deviceId: string, text: string): Promise<SendOutcome> {
		const clean = cleanText(text, MESH_TEXT_MAX);
		if (!clean) return Promise.reject(new Error("Nothing to send."));
		const mesh = this.running();
		// Long enough for a connection that breaks now to come back at another address.
		const connected = mesh.getDevices().some(({ id, state }) => id === deviceId && state === "connected");
		return mesh.send(deviceId, { kind: "text", text: clean }, { safeToRepeat: true, timeoutMs: connected ? SAY_WITHIN_MS : 0 });
	}

	async forget(deviceId: string): Promise<void> {
		if (this.mesh) this.mesh.forget(deviceId);
		else await saveKnownDevices((await loadKnownDevices()).filter(({ id }) => id !== deviceId));
		this.push();
	}

	/** At quit. Nothing starts again after it. */
	async stop(): Promise<void> {
		this.closed = true;
		await this.halt();
	}

	private async halt(): Promise<void> {
		if (this.lockTimer) clearTimeout(this.lockTimer);
		if (this.rereadTimer) clearInterval(this.rereadTimer);
		this.lockTimer = null;
		this.rereadTimer = null;
		const mesh = this.mesh;
		this.mesh = null;
		let lastSeen: KnownDevice[] | null = null;
		mesh?.on("known", (devices) => { lastSeen = devices; });
		await mesh?.stop();
		if (lastSeen) await saveKnownDevices(lastSeen);
		this.lock?.release();
		this.lock = null;
	}

	/** Entering a group is the wish to be connected, so it also switches the mesh on. */
	private enterGroup(secret: Buffer): Promise<void> {
		return this.change(async (state) => {
			if (state.groupSecret) throw new Error("This device is already in a group. Leave it first.");
			this.requireTransport();
			await saveKnownDevices([]);
			return { ...state, groupSecret: secret.toString("hex"), enabled: true };
		});
	}

	/** Every change of what runs restarts it: the sidecar takes its topic, key and DHT mode only at its start. */
	private change(edit: (state: MeshState) => MeshState | Promise<MeshState>): Promise<void> {
		return this.inTurn(async () => {
			await this.unlocked();
			await this.halt();
			try {
				await saveMeshState(await edit(await this.unlocked()));
			} finally {
				await this.settle();
				this.push();
			}
		});
	}

	private requireTransport(): void {
		if (!this.transport()) throw new Error(`${MESH_UNAVAILABLE_PREFIX}This build of dev3 does not contain the mesh.`);
	}

	private async settle(): Promise<void> {
		const state = await loadMeshState();
		if (this.closed || this.mesh || !state?.groupSecret || !shouldRun(state)) return;
		const transport = this.transport();
		if (!transport) return;
		if (!this.takeLock()) {
			this.lockTimer = setTimeout(() => {
				this.lockTimer = null;
				void this.startIfWanted();
			}, LOCK_RETRY_MS);
			this.lockTimer.unref?.();
			return;
		}
		const known = await loadKnownDevices();
		// dev3 began to quit while the files were read.
		if (this.closed) {
			this.lock?.release();
			this.lock = null;
			return;
		}
		const deviceSeed = Buffer.from(state.deviceSeed, "hex");
		const mesh = new DeviceMesh({
			groupSecret: Buffer.from(state.groupSecret, "hex"),
			deviceSeed,
			deviceKey: devicePublicKey(deviceSeed),
			info: { name: state.deviceName, platform: process.platform as "linux", arch: process.arch, version: BUILD_VERSION },
			known,
			helpNetwork: state.contribute,
			transport,
			tunnel: { opener: this.opener, listen, dial, allowed: state.tunnel },
			forward: state.forward,
		});
		mesh.on("change", () => this.push());
		mesh.on("known", (devices) => void this.inTurn(async () => {
			if (this.mesh === mesh) await saveKnownDevices(devices);
		}));
		mesh.on("message", (deviceId, payload) => this.heard(mesh, deviceId, payload));
		this.mesh = mesh;
		mesh.start();
		const running = runKey(state);
		this.rereadTimer = setInterval(() => void this.inTurn(async () => {
			if (this.mesh !== mesh) return;
			const now = await loadMeshState();
			if (runKey(now) === running) {
				if (now && now.tunnel !== mesh.getTunnel().allowed) mesh.allowTunnel(now.tunnel);
				if (now && now.forward !== mesh.getForward().allowed) mesh.allowForward(now.forward);
				return;
			}
			await this.halt();
			await this.settle();
			this.push();
		}), this.rereadMs);
		this.rereadTimer.unref?.();
	}

	/** Two dev3 of one computer share one device key, and two devices with one key would push each other out. */
	private takeLock(): boolean {
		markDev3HostThread();
		mkdirSync(MESH_DIR, { recursive: true, mode: 0o700 });
		const result = acquireRunLock(MESH_DIR, "mesh");
		if (result.ok) this.lock = result.lock;
		return result.ok;
	}

	/** Shown to the person as text, and nowhere else: it is another device's data, never a word to an agent. */
	private heard(mesh: DeviceMesh, deviceId: string, payload: unknown): void {
		if (!isRecord(payload) || payload.kind !== "text") return;
		const text = cleanText(payload.text, MESH_TEXT_MAX);
		if (!text) return;
		const deviceName = mesh.getDevices().find(({ id }) => id === deviceId)?.name ?? "?";
		this.messages = [{ id: crypto.randomUUID(), deviceId, deviceName, text, at: Date.now() }, ...this.messages].slice(0, MESSAGES_KEPT);
		this.push();
	}

	private running(): DeviceMesh {
		if (!this.mesh) throw new Error("The mesh is not running.");
		return this.mesh;
	}

	private async unlocked(): Promise<MeshState> {
		const state = await loadMeshState();
		if (!isUnlocked(state)) throw new Error(`${MESH_UNAVAILABLE_PREFIX}The mesh is a closed beta.`);
		return state ?? newMeshState();
	}

	private inTurn<T>(run: () => Promise<T>): Promise<T> {
		const result = this.queue.then(run);
		this.queue = result.catch((error) => log.warn("A mesh step failed", { error: String(error) }));
		return result;
	}

	private push(): void {
		this.pushTimer ??= setTimeout(() => {
			this.pushTimer = null;
			void this.view().then((mesh) => mesh && getPushMessage()?.("meshUpdated", { mesh })).catch(() => {});
		}, PUSH_EVERY_MS);
	}
}

/** What the running mesh was started with. Its name and its routes may change without a restart. */
function runKey(state: MeshState | null): string {
	return JSON.stringify(state && [shouldRun(state), state.contribute, state.deviceSeed, state.groupSecret]);
}

function shouldRun(state: MeshState): boolean {
	return state.enabled && state.groupSecret !== null && isUnlocked(state);
}

function isUnlocked(state: MeshState | null): boolean {
	return state?.unlocked === true || process.env.DEV3_MESH === "1";
}

export const meshService = new MeshService();
