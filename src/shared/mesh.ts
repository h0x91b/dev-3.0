/** The private mesh of one person's dev3 machines: what the host, the window and the CLI agree on. */

export const MESH_PROTOCOL = 1;
export const MESH_MIN_PROTOCOL = 1;

export const MESH_NAME_MAX = 64;
export const MESH_TEXT_MAX = 2000;

/**
 * - `unreachable`: found on the network, but no direct connection could be made
 * - `incompatible`: connected, but its dev3 speaks a protocol this one does not
 */
export type MeshLinkState = "connected" | "connecting" | "unreachable" | "offline" | "incompatible";

export type MeshPlatform = "darwin" | "linux" | "win32" | "other";

export interface MeshDeviceView {
	/** The device's public key, hex. */
	id: string;
	/** Null for a device that was found but never proved it belongs to the group. */
	name: string | null;
	platform: MeshPlatform;
	arch: string;
	version: string;
	state: MeshLinkState;
	firstConnectedAt: number | null;
	lastConnectedAt: number | null;
	latencyMs: number | null;
}

export interface MeshNetworkView {
	online: boolean;
	/** The local network gives every connection another port (a VPN, a strict NAT): two such sides never connect directly. */
	restricted: boolean;
	/** This machine answers strangers' lookups now: the setting allows it and its address is stable and open. */
	helping: boolean;
}

export interface MeshTextMessage {
	id: string;
	deviceId: string;
	deviceName: string;
	text: string;
	at: number;
}

/** Everything the window and `dev3 mesh status` show. Never holds the group secret. */
export interface MeshView {
	/** `not-in-build`: this build ships no mesh; `other-dev3`: another dev3 on this computer runs it. */
	availability: "ready" | "not-in-build" | "other-dev3";
	enabled: boolean;
	/** "Contribute to public DHT network": answer strangers' lookups when this computer's address allows it. */
	contribute: boolean;
	inGroup: boolean;
	deviceName: string;
	deviceId: string;
	network: MeshNetworkView | null;
	devices: MeshDeviceView[];
	/** The last texts from other devices, newest first. Kept until dev3 restarts. */
	messages: MeshTextMessage[];
}

/** What only the person may do; never an agent. */
export const MESH_USER_ACTIONS = ["unlock", "on", "off", "contribute", "create", "join", "leave", "secret", "rename", "forget", "say"] as const;
export type MeshUserAction = (typeof MESH_USER_ACTIONS)[number];

export const MESH_USER_ONLY_PREFIX = "mesh-user-only: ";
export const MESH_UNAVAILABLE_PREFIX = "mesh-unavailable: ";
