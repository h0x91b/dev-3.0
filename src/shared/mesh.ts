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
	/** How the bytes travel; null while not connected. */
	route: "direct" | "member" | "cloudflare" | null;
	/** The machine in between, when the route is `member`. */
	via: string | null;
}

export interface MeshNetworkView {
	online: boolean;
	/** The local network gives every connection another port (a VPN, a strict NAT): two such sides never connect directly. */
	restricted: boolean;
	/** This machine answers strangers' lookups now: the setting allows it and its address is stable and open. */
	helping: boolean;
}

/** The person's own Cloudflare tunnel for the mesh, the last way when there is no direct one. */
export interface MeshTunnelView {
	/** Whether dev3 may open one on this computer. Off by default. */
	allowed: boolean;
	state: "closed" | "opening" | "open";
	/** `own-command`: the remote access runs a tunnel command of the person's own, so dev3 starts no cloudflared; `refused`: Cloudflare gave no tunnel, dev3 asks again later. */
	problem: "no-cloudflared" | "own-command" | "refused" | null;
	/** Until dev3 asks again, when the problem is `refused`. */
	retryInMinutes: number | null;
}

/** Passing encrypted traffic on between two other machines of the group. */
export interface MeshForwardView {
	/** Off by default. */
	allowed: boolean;
	/** Pairs of machines this one connects now. */
	pairs: number;
	/** Passed on since the mesh started. */
	bytes: number;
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
	tunnel: MeshTunnelView;
	forward: MeshForwardView;
	devices: MeshDeviceView[];
	/** The last texts from other devices, newest first. Kept until dev3 restarts. */
	messages: MeshTextMessage[];
}

/** What only the person may do; never an agent. */
export const MESH_USER_ACTIONS = ["unlock", "on", "off", "contribute", "tunnel", "forward", "create", "join", "leave", "secret", "rename", "forget", "say"] as const;
export type MeshUserAction = (typeof MESH_USER_ACTIONS)[number];

export const MESH_USER_ONLY_PREFIX = "mesh-user-only: ";
export const MESH_UNAVAILABLE_PREFIX = "mesh-unavailable: ";
