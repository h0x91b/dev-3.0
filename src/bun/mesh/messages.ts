/** Messages between two authenticated devices. All of it is a stranger's input until it passed here. */
import { MESH_MIN_PROTOCOL, MESH_NAME_MAX, MESH_PROTOCOL, type MeshPlatform } from "../../shared/mesh";

export const MESSAGE_FRAME_LIMIT = 64 * 1024;

export const MESSAGE_TYPES = ["device.hello", "ping", "pong", "event", "request", "response", "ack", "error"] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

export interface MeshMessage {
	id: string;
	type: MessageType;
	timestamp: number;
	/** The message this one answers. */
	replyTo?: string;
	payload: unknown;
}

export interface DeviceInfo {
	name: string;
	platform: MeshPlatform;
	arch: string;
	version: string;
	protocol: number;
	minProtocol: number;
	/** Offers to pass encrypted traffic on between two other machines of the group. */
	forwards: boolean;
}

const ID = /^[A-Za-z0-9-]{8,64}$/;

export function parseMessage(frame: Uint8Array): MeshMessage | null {
	let raw: unknown;
	try {
		raw = JSON.parse(Buffer.from(frame).toString("utf8"));
	} catch {
		return null;
	}
	if (!isRecord(raw)) return null;
	const { id, type, timestamp, replyTo, payload } = raw;
	if (typeof id !== "string" || !ID.test(id)) return null;
	if (!MESSAGE_TYPES.includes(type as MessageType)) return null;
	if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
	if (replyTo !== undefined && (typeof replyTo !== "string" || !ID.test(replyTo))) return null;
	return { id, type: type as MessageType, timestamp, ...(replyTo ? { replyTo } : {}), payload: payload ?? null };
}

export function parseDeviceInfo(payload: unknown): DeviceInfo | null {
	if (!isRecord(payload)) return null;
	const { protocol, minProtocol } = payload;
	if (!isProtocol(protocol) || !isProtocol(minProtocol) || minProtocol > protocol) return null;
	const platform = payload.platform as MeshPlatform;
	return {
		name: cleanName(payload.name) || "?",
		platform: ["darwin", "linux", "win32"].includes(platform) ? platform : "other",
		arch: token(payload.arch, 16),
		version: token(payload.version, 40),
		protocol,
		minProtocol,
		forwards: payload.forwards === true,
	};
}

export function speaksOurProtocol(info: DeviceInfo): boolean {
	return info.minProtocol <= MESH_PROTOCOL && info.protocol >= MESH_MIN_PROTOCOL;
}

/** Plain text for a person: no control characters, nothing that reorders the text around it, a bounded length. */
export function cleanText(value: unknown, max: number): string {
	if (typeof value !== "string") return "";
	const visible = value.slice(0, max * 4).replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/[^\P{C}\n\u200d]/gu, "");
	return [...visible].slice(0, max).join("").trim();
}

/** One line; empty when nothing of it would be visible. */
export function cleanName(value: unknown): string {
	const name = cleanText(value, MESH_NAME_MAX).replace(/\s+/g, " ");
	return name.replace(/[\p{DI}\s]/gu, "") ? name : "";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isProtocol = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 1_000_000;

function token(value: unknown, max: number): string {
	return typeof value === "string" && value.length <= max && /^[0-9A-Za-z.+_-]+$/.test(value) ? value : "?";
}
