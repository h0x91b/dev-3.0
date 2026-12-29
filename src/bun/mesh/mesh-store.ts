/** The mesh's files, all under `~/.dev3.0/mesh/`: `mesh.json` with the keys (0600), `devices.json` with who was met. */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { atomicWriteFile } from "../atomic-write";
import { DEV3_HOME } from "../paths";
import type { KnownDevice } from "./device-mesh";
import { cleanName, isRecord, parseDeviceInfo } from "./messages";

export const MESH_DIR = join(DEV3_HOME, "mesh");
const STATE_FILE = join(MESH_DIR, "mesh.json");
const DEVICES_FILE = join(MESH_DIR, "devices.json");

export interface MeshState {
	/** The closed beta is open on this computer. */
	unlocked: boolean;
	enabled: boolean;
	contribute: boolean;
	/** May open a Cloudflare tunnel to this computer when there is no direct way. */
	tunnel: boolean;
	/** Passes encrypted traffic on between two other machines of the group. */
	forward: boolean;
	deviceName: string;
	/** 32 bytes, hex: this device's identity. */
	deviceSeed: string;
	createdAt: number;
	/** 32 bytes, hex. */
	groupSecret: string | null;
}

/** Null while the person never touched the mesh. An unreadable file throws: a new identity must never replace it silently. */
export async function loadMeshState(): Promise<MeshState | null> {
	const raw = await readJson(STATE_FILE);
	if (raw === null) return null;
	if (!isRecord(raw) || !isHex32(raw.deviceSeed) || (raw.groupSecret !== null && !isHex32(raw.groupSecret))) throw new Error(`${STATE_FILE} is damaged`);
	return {
		unlocked: raw.unlocked === true,
		enabled: raw.enabled === true,
		contribute: raw.contribute !== false,
		tunnel: raw.tunnel === true,
		forward: raw.forward === true,
		deviceName: cleanName(raw.deviceName) || defaultName(),
		deviceSeed: raw.deviceSeed,
		createdAt: Number(raw.createdAt) || 0,
		groupSecret: raw.groupSecret as string | null,
	};
}

export function newMeshState(): MeshState {
	return { unlocked: false, enabled: false, contribute: true, tunnel: false, forward: false, deviceName: defaultName(), deviceSeed: randomBytes(32).toString("hex"), createdAt: Date.now(), groupSecret: null };
}

export const saveMeshState = (state: MeshState): Promise<void> => writePrivate(STATE_FILE, state);

/** Of another group nobody is known: the list belongs to the group it was met in. */
export async function loadKnownDevices(): Promise<KnownDevice[]> {
	const raw = await readJson(DEVICES_FILE).catch(() => null);
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((entry): KnownDevice[] => {
		const info = isRecord(entry) ? parseDeviceInfo(entry.info) : null;
		if (!info || !isHex32(entry.id)) return [];
		return [{ id: entry.id, info, firstConnectedAt: Number(entry.firstConnectedAt) || 0, lastConnectedAt: Number(entry.lastConnectedAt) || 0 }];
	});
}

export const saveKnownDevices = (devices: KnownDevice[]): Promise<void> => writePrivate(DEVICES_FILE, devices);

async function writePrivate(path: string, value: unknown): Promise<void> {
	await mkdir(MESH_DIR, { recursive: true, mode: 0o700 });
	await atomicWriteFile(path, async (temp) => {
		await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
		await chmod(temp, 0o600);
	});
}

async function readJson(path: string): Promise<unknown> {
	try {
		return JSON.parse(await readFile(path, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		// JSON.parse quotes what it could not read, and that would be a key.
		if (error instanceof SyntaxError) throw new Error(`${path} is damaged`);
		throw error;
	}
}

const isHex32 = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const defaultName = (): string => cleanName(hostname().replace(/\.(local|lan|home)$/i, "")) || "dev3";
