// Single-instance launch on Linux (#2039) and macOS: a desktop launch asks a running
// instance of the same build to show a window, and exits if one agrees. Nothing is ever
// killed. See decisions/2026/10/25/linux-launch-hands-off-to-running-instance.md and 2026/12/05/macos-quit-cannot-leave-an-orphan.md.

import { readFileSync } from "node:fs";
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
	/** Whether a declining peer is worth a warning; unset warns about every decline. */
	isWarnablePeer?: (endpoint: string, pid: number) => boolean | Promise<boolean>;
}

/** A running desktop instance on the same data that is a different install or build. */
export interface RunningPeerConflict {
	pid: number;
	/** "older-build": a peer from before this check, which answers "platform" or "Unknown method". */
	reason: "other-install" | "other-build" | "older-build";
	/** The peer's version and short commit, for display. */
	version?: string;
}

export interface HandoffResult {
	/** The endpoint that took over; the newcomer exits. Null: launch normally. */
	takenOverBy: string | null;
	conflicts: RunningPeerConflict[];
}

/** `1.64.0+3f2a9c1d0@<build time>` -> `1.64.0 (3f2a9c1)`; the time stays out of the UI. */
export function formatBuildForDisplay(build: string | undefined): string | undefined {
	if (!build) return undefined;
	const plus = build.indexOf("+");
	if (plus < 0) return build.split("@")[0] || undefined;
	const version = build.slice(0, plus);
	const commit = build.slice(plus + 1).split("@")[0];
	return commit && commit !== "unknown" ? `${version} (${commit.slice(0, 7)})` : version;
}

interface PeerAnswer {
	endpoint: string;
	response: CliResponse | null;
}

/** Asks every live peer at once, so the wait is one timeout; the first acceptor in order wins. */
export async function handOffToRunningInstance(deps: HandoffDeps): Promise<HandoffResult> {
	// Unix sockets only: Windows loopback records never reach this (Windows never tries).
	const endpoints = deps.peers().filter((endpoint) => endpoint.endsWith(".sock"));
	const answers: PeerAnswer[] = await Promise.all(endpoints.map(async (endpoint) => {
		const request: CliRequest = { id: `handoff-${process.pid}`, method: LAUNCH_ACTIVATE_METHOD, params: { bundle: deps.bundle, build: deps.build } };
		const response = await deps.request(endpoint, request, PER_PEER_TIMEOUT_MS).catch(() => null);
		return { endpoint, response };
	}));
	const replyOf = (response: CliResponse | null) => (response?.ok ? (response.data as LaunchActivateReply | undefined) : undefined);
	const acceptor = answers.find(({ response }) => replyOf(response)?.activated === true);
	if (acceptor) return { takenOverBy: acceptor.endpoint, conflicts: [] };

	const conflicts: RunningPeerConflict[] = [];
	for (const { endpoint, response } of answers) {
		const reply = replyOf(response);
		const reason = reply?.reason ?? response?.error ?? "no-response";
		log.info("Running instance did not take over this launch", { endpoint, reason, build: reply?.build });
		const pid = Number.parseInt(endpoint.slice(endpoint.lastIndexOf("/") + 1), 10);
		if (!Number.isInteger(pid)) continue;
		let conflict: RunningPeerConflict | null = null;
		if (reason === "other-install" || reason === "other-build") conflict = { pid, reason, version: formatBuildForDisplay(reply?.build) };
		else if (reason === "platform" || reason.startsWith("Unknown method")) conflict = { pid, reason: "older-build" };
		if (!conflict) continue;
		if (deps.isWarnablePeer && !(await deps.isWarnablePeer(endpoint, pid))) {
			log.info("Not warning about a running peer: a guest, dev or unknown instance", { endpoint, reason: conflict.reason });
			continue;
		}
		conflicts.push(conflict);
	}
	return { takenOverBy: null, conflicts };
}

/** A packaged stable or canary bundle; electrobun names dev bundles `<name>-dev.app`. */
export function isPackagedAppExecutable(path: string | null): boolean {
	const match = path?.match(/\/([^/]+)\.app\/Contents\/MacOS\/[^/]+$/);
	return !!match && !match[1].endsWith("-dev");
}

/** The peer's `<pid>.meta.json` names its host task when a pane launched it (#931). */
export function readPeerHostTaskId(endpoint: string): string | null {
	try {
		const meta = JSON.parse(readFileSync(endpoint.replace(/\.sock$/, ".meta.json"), "utf-8")) as { hostTaskId?: unknown };
		return typeof meta.hostTaskId === "string" && meta.hostTaskId ? meta.hostTaskId : null;
	} catch (err) {
		log.warn("Could not read a running peer's metadata; treating it as a desktop launch", { endpoint, error: String(err) });
		return null;
	}
}

let procPidPath: ((pid: number) => string | null) | null | undefined;

/** macOS `proc_pidpath`: the peer's absolute executable, or null when it cannot be read. */
export async function macExecutablePath(pid: number): Promise<string | null> {
	if (procPidPath === undefined) {
		try {
			const { dlopen, FFIType, ptr } = await import("bun:ffi");
			const lib = dlopen("libSystem.B.dylib", { proc_pidpath: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 } });
			procPidPath = (target) => {
				const buffer = new Uint8Array(4096);
				const length = lib.symbols.proc_pidpath(target, ptr(buffer), buffer.byteLength);
				return length > 0 ? new TextDecoder().decode(buffer.subarray(0, length)) : null;
			};
		} catch (err) {
			log.warn("proc_pidpath unavailable; running peers will not be named", { error: String(err) });
			procPidPath = null;
		}
	}
	return procPidPath ? procPidPath(pid) : null;
}

/** Warn only about a packaged desktop app that no task pane launched: anything else is a deliberate extra. */
export async function isWarnableMacPeer(endpoint: string, pid: number): Promise<boolean> {
	if (readPeerHostTaskId(endpoint)) return false;
	const executable = await macExecutablePath(pid);
	if (!isPackagedAppExecutable(executable)) {
		log.info("Running peer is not a packaged app", { pid, executable });
		return false;
	}
	return true;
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
