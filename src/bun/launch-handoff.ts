// Single-instance launch on Linux (#2039) and macOS: a desktop launch asks a running
// instance of the same build to show a window, and exits if one agrees. Nothing is ever
// killed. See decisions/2026/10/25/linux-launch-hands-off-to-running-instance.md and 2026/12/05/macos-quit-cannot-leave-an-orphan.md.

import type { CliRequest, CliResponse } from "../shared/types";
import { createLogger } from "./logger";

const log = createLogger("launch-handoff");

export const LAUNCH_ACTIVATE_METHOD = "app.activate";
const PER_PEER_TIMEOUT_MS = 1500;

export interface LaunchActivateReply {
	activated: boolean;
	/** Why a peer declined; "other-install" and "other-build" also drive the macOS warning. */
	reason?: string;
	/** The peer's own build, sent with a decline so the newcomer can name it. */
	build?: string;
}

/** What a running desktop instance does when a newcomer asks it to take over. */
export type LaunchActivationHost = (bundle: string, build: string) => LaunchActivateReply;

let activationHost: LaunchActivationHost | null = null;

/** Installed by the desktop entry once it can open windows; headless never sets it. */
export function setLaunchActivationHost(host: LaunchActivationHost | null): void {
	activationHost = host;
}

/** `app.activate` socket handler: decline unless a window host is installed. */
export function handleLaunchActivate(params: Record<string, unknown>): LaunchActivateReply {
	if (!activationHost) return { activated: false, reason: "no-window-host" };
	const bundle = typeof params.bundle === "string" ? params.bundle : "";
	if (!bundle) return { activated: false, reason: "no-bundle" };
	return activationHost(bundle, typeof params.build === "string" ? params.build : "");
}

export interface ActivationPolicyInput {
	platform: NodeJS.Platform;
	/** This instance's own bundle; a peer accepts only an identical one. */
	bundle: string;
	ownBundle: string;
	/** Version, commit and build time; macOS compares them because a replaced bundle keeps its path. */
	build: string;
	ownBuild: string;
	/** Set when an agent pane or devScript launched this instance (a "guest"). */
	hostTaskId: string | null;
	/** A `bun run dev` instance (DEV3_FRESH_START): a deliberate extra, never a conflict. */
	devLaunch?: boolean;
	windowCount: number;
}

/** The peer-side decision, kept pure so every refusal is testable. */
export function decideLaunchActivation(input: ActivationPolicyInput): LaunchActivateReply & { open?: boolean } {
	if (input.platform !== "linux" && input.platform !== "darwin") return { activated: false, reason: "platform" };
	if (input.hostTaskId) return { activated: false, reason: "guest-instance" };
	if (input.devLaunch) return { activated: false, reason: "dev-instance" };
	if (input.bundle !== input.ownBundle) return { activated: false, reason: "other-install", build: input.ownBuild };
	if (input.platform === "darwin" && input.build !== input.ownBuild) {
		return { activated: false, reason: "other-build", build: input.ownBuild };
	}
	return { activated: true, open: input.windowCount === 0 };
}

export interface NewcomerPolicyInput {
	platform: NodeJS.Platform;
	env: Record<string, string | undefined>;
}

/**
 * Only an ordinary Linux or macOS desktop launch hands off. A guest (DEV3_TASK_ID)
 * or a dev launch (DEV3_FRESH_START) is a deliberate extra instance; Windows keeps
 * its current behavior.
 */
export function shouldTryLaunchHandoff(input: NewcomerPolicyInput): boolean {
	const platformTries = input.platform === "linux" || input.platform === "darwin";
	return platformTries && !input.env.DEV3_TASK_ID && input.env.DEV3_FRESH_START !== "1";
}

export type PeerRequest = (endpoint: string, request: CliRequest, timeoutMs: number) => Promise<CliResponse | null>;

export interface HandoffDeps {
	peers: () => string[];
	request: PeerRequest;
	bundle: string;
	build: string;
}

/** A running desktop instance on the same data that is a different install or build. */
export interface RunningPeerConflict {
	pid: number;
	/** "older-build": a peer from before this check, which answers "platform" or "Unknown method". */
	reason: "other-install" | "other-build" | "older-build";
	build?: string;
}

export interface HandoffResult {
	/** The endpoint that took over; the newcomer exits. Null: launch normally. */
	takenOverBy: string | null;
	conflicts: RunningPeerConflict[];
}

/** Asks each live peer in turn; the first one that accepts ends the walk. */
export async function handOffToRunningInstance(deps: HandoffDeps): Promise<HandoffResult> {
	const conflicts: RunningPeerConflict[] = [];
	for (const endpoint of deps.peers()) {
		// Unix sockets only: Windows loopback records never reach this (Windows never tries).
		if (!endpoint.endsWith(".sock")) continue;
		const request: CliRequest = { id: `handoff-${process.pid}`, method: LAUNCH_ACTIVATE_METHOD, params: { bundle: deps.bundle, build: deps.build } };
		const response = await deps.request(endpoint, request, PER_PEER_TIMEOUT_MS).catch(() => null);
		const reply = response?.ok ? (response.data as LaunchActivateReply | undefined) : undefined;
		if (reply?.activated === true) return { takenOverBy: endpoint, conflicts };
		const reason = reply?.reason ?? response?.error ?? "no-response";
		log.info("Running instance did not take over this launch", { endpoint, reason, build: reply?.build });
		const pid = Number.parseInt(endpoint.slice(endpoint.lastIndexOf("/") + 1), 10);
		if (!Number.isInteger(pid)) continue;
		if (reason === "other-install" || reason === "other-build") conflicts.push({ pid, reason, build: reply?.build });
		else if (reason === "platform" || reason.startsWith("Unknown method")) conflicts.push({ pid, reason: "older-build" });
	}
	return { takenOverBy: null, conflicts };
}

let runningPeerNotice: RunningPeerConflict[] = [];

/** Kept for the first window, which pulls it once: a push before mount would be lost. */
export function setRunningPeerNotice(conflicts: RunningPeerConflict[]): void {
	runningPeerNotice = conflicts;
}

export function consumeRunningPeerNotice(): RunningPeerConflict[] {
	const notice = runningPeerNotice;
	runningPeerNotice = [];
	return notice;
}

/** One NDJSON request over a Unix socket; null on timeout or any transport error. */
export const requestOverUnixSocket: PeerRequest = (endpoint, request, timeoutMs) =>
	new Promise((resolve) => {
		let buffered = "";
		let settled = false;
		const finish = (value: CliResponse | null) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(value);
		};
		const timer = setTimeout(() => finish(null), timeoutMs);
		const parse = (): CliResponse | null => {
			const line = buffered.split("\n").find((part) => part.trim());
			if (!line) return null;
			try {
				return JSON.parse(line) as CliResponse;
			} catch {
				return null;
			}
		};
		Bun.connect({
			unix: endpoint,
			socket: {
				open(socket) {
					socket.write(JSON.stringify(request) + "\n");
				},
				data(socket, chunk) {
					buffered += Buffer.from(chunk).toString("utf-8");
					if (buffered.includes("\n")) {
						finish(parse());
						socket.end();
					}
				},
				close() {
					finish(parse());
				},
				error() {
					finish(null);
				},
			},
		}).catch(() => finish(null));
	});
