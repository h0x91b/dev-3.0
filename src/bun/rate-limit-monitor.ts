/**
 * Agent rate-limit monitor — periodically reads local rate-limit sources and
 * pushes changes to the renderer:
 *
 * - Claude: the legacy global dump plus one dump per managed account under
 *   ~/.dev3.0/data/rate-limits/claude/, written by the injected `dev3 statusline`
 *   wrapper on every statusLine refresh (see src/cli/commands/statusline.ts).
 * - Antigravity: one dump per account under ~/.dev3.0/data/rate-limits/agy/, written
 *   by `dev3 statusline agy` from the per-session `--settings` statusLine.
 * - Codex: the newest rollout file under each system or managed CODEX_HOME's
 *   sessions/YYYY/MM/DD/ directory — the tail contains `token_count` events
 *   with a `rate_limits` object.
 * - Codex monthly credits: a cached read-only request through the locally
 *   authenticated `codex app-server`, with rollout-only fallback.
 *
 * - Kimi Code: an opt-in, cached request to the user's own provider base URL
 *   (`/v1/usages`) with that provider's catalog key.
 *
 * Also owns the static `--settings` file injected into Claude launches, which
 * routes the session's statusLine through `dev3 statusline`.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { loadAllAccountLimits, readAllAccountLimits } from "./harness/account-limits";
import { defaultHarnessAccountsRoot, harnessSubscriptionKeys, readHarnessAccountIds, registeredHarnessAccountIds } from "./harness/accounts";
import { CLAUDE_ARTIFACT_SKILL_OVERRIDES } from "../shared/artifacts-switch";
import type { AgentRateLimitSnapshot, AgentRateLimitsReport, StatusLineSegmentMode } from "../shared/rate-limits";
import {
	RATE_LIMIT_ACTIVITY_WINDOW_MS,
	extractCodexSnapshotFromRolloutLines,
	hasReportedLimits,
	isRateLimitSnapshotRecent,
	mergeClaudeWindows,
	mergeCodexRateLimitSnapshots,
	parseAgyQuotaDump,
	parseClaudeStatusLinePayload,
	kimiUsageUrl,
	parseKimiUsage,
	rateLimitActivityAt,
	rateLimitLoginKey,
	withElapsedResets,
} from "../shared/rate-limits";
import type { AgentSessionStats } from "../shared/session-stats";
import { SESSION_STATS_RECENT_MS, parseClaudeSessionStats } from "../shared/session-stats";
import { fetchCodexRateLimitSnapshot } from "./codex-rate-limits";
import { providerDisplayName, type CatalogProvider } from "../shared/model-catalog";
import { readModelCatalog, readProviderKeys } from "./model-catalog-store";
import { loadProjects, loadTasks, loadVirtualProjects } from "./data";
import { TERMINAL_STATUSES, getTaskTitle } from "../shared/types";
import type { Project, Task, TaskStatus } from "../shared/types";
import { codexLoginKey } from "../shared/agent-accounts";
import { type AccountsReading, readAccounts } from "./agent-accounts";
import { ChangedFiles, eachOf, type FileFacts, filesIn } from "./changed-files";
import { CLAUDE_PIN_DUMPS, claudeDumpFilePath, claudeLoginDigest, claudeSubscriptionKey, managedClaudeAccountIdForConfigDir } from "../shared/claude-config-dir";
import { withClaudeMeasurements } from "../shared/claude-usage-evidence";
import { DEV3_HOME } from "./paths";
import { createLogger } from "./logger";
import { traceJob } from "./stall-breadcrumbs";
import { joinSubscriptionUsage, type LoginUsage, noteTerminalUsage, terminalUsage } from "./subscription-usage";
import { loadSettings } from "./settings";

const log = createLogger("rate-limit-monitor");
const POLL_INTERVAL_MS = 30_000;
/** Avoid spawning app-server and hitting the account endpoint every poll. */
const CODEX_LIVE_REFRESH_MS = 5 * 60_000;
/** One usage request per Kimi provider per interval, success or not. */
const KIMI_USAGE_REFRESH_MS = 5 * 60_000;
const KIMI_USAGE_TIMEOUT_MS = 10_000;
/** How much of a rollout file tail to scan for the last rate_limits event. */
const CODEX_TAIL_BYTES = 256 * 1024;
/** How many most-recent day directories to consider when locating the live rollout. */
const CODEX_DAY_DIRS_TO_SCAN = 3;

export const RATE_LIMITS_DIR = join(DEV3_HOME, "data", "rate-limits");
/** Per-account agy quota dumps, written by `dev3 statusline agy` and named by a hash of the email. */
export const AGY_RATE_LIMITS_DIR = join(RATE_LIMITS_DIR, "agy");
/** Per-task Claude session dumps, written by `dev3 statusline` inside a dev3 task. */
export const CLAUDE_SESSION_STATS_DIR = join(RATE_LIMITS_DIR, "sessions");
/** The dev3-managed settings file injected via `claude --settings <path>`. It
 * always suppresses the one-time bypass-permission confirmation and optionally
 * routes statusLine through `dev3 statusline` (see buildClaudeManagedSettings). */
export const CLAUDE_STATUSLINE_SETTINGS_PATH = join(RATE_LIMITS_DIR, "claude-statusline-settings.json");
/** The same file plus `awsAuthRefresh`, for launches that inject a picked AWS
 *  profile. A separate path, so the shared file never flips between launches. */
export const CLAUDE_BEDROCK_SSO_SETTINGS_PATH = join(RATE_LIMITS_DIR, "claude-bedrock-sso-settings.json");
const withoutArtifacts = (path: string): string => path.replace(/\.json$/, "-no-artifacts.json");
/** The shared file for launches in a project with dev3 artifacts turned off. */
export const CLAUDE_NO_ARTIFACTS_SETTINGS_PATH = withoutArtifacts(CLAUDE_STATUSLINE_SETTINGS_PATH);
/** Claude runs this when Bedrock credentials fail. It reads the AWS_PROFILE the
 *  launch injected, so one command serves every profile. */
export const AWS_SSO_REFRESH_COMMAND = "aws sso login";

type PushMessageFn = (name: string, payload: unknown) => void;

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pushMessageFn: PushMessageFn | null = null;
let lastPushedKey = "";
let cachedReport: AgentRateLimitsReport | null = null;
const cachedCodexLiveSnapshots = new Map<string, AgentRateLimitSnapshot>();
const codexLiveAttemptedAt = new Map<string, number>();
const codexLiveRequests = new Map<string, Promise<AgentRateLimitSnapshot | null>>();
const cachedKimiSnapshots = new Map<string, AgentRateLimitSnapshot>();
const kimiAttemptedAt = new Map<string, number>();
const kimiRequests = new Map<string, Promise<void>>();
/** Hash of a provider's base URL + key: a change drops its cached reading. */
const kimiConfigStamps = new Map<string, string>();
/** `<providerId>:<failure kind>` pairs already logged, so a dead endpoint warns once. */
const kimiWarned = new Set<string>();

const SEGMENT_FLAGS: Record<StatusLineSegmentMode, string> = { usage: "", account: " --account", hidden: " --capture-only" };

/**
 * Build the dev3-managed Claude settings object injected via `claude --settings`.
 * `skipDangerousModePermissionPrompt` is ALWAYS present: dev3 launches every
 * Claude session with a dangerous-bypass flag available (`--allow-dangerously-
 * skip-permissions` or a preset's `--dangerously-skip-permissions`), which would
 * otherwise trigger a one-time confirmation prompt on startup. When rate-limit
 * tracking is on, statusLine is also routed through `dev3 statusline`. With
 * `awsSsoRefresh`, an expired AWS SSO session opens the browser login itself;
 * `segment` picks what the wrapper adds after the user's own statusLine.
 * `artifactsOff` hides the dev3 artifact skills from the model.
 */
export function buildClaudeManagedSettings(
	dev3Bin: string,
	includeStatusLine: boolean,
	awsSsoRefresh = false,
	segment: StatusLineSegmentMode = "usage",
	artifactsOff = false,
): Record<string, unknown> {
	const settings: Record<string, unknown> = { skipDangerousModePermissionPrompt: true };
	if (artifactsOff) settings.skillOverrides = CLAUDE_ARTIFACT_SKILL_OVERRIDES;
	if (includeStatusLine) {
		settings.statusLine = { type: "command", command: `"${dev3Bin}" statusline${SEGMENT_FLAGS[segment]}` };
	}
	if (awsSsoRefresh) settings.awsAuthRefresh = AWS_SSO_REFRESH_COMMAND;
	return settings;
}

/**
 * Write (once) the dev3-managed Claude settings file and return its path. Always
 * carries skipDangerousModePermissionPrompt; includes the statusLine wrapper only
 * when rate-limit tracking is on, and `awsAuthRefresh` (in its own file) when
 * `awsSsoRefresh`. `artifactsOff` gets its own file too, because projects with and
 * without it launch side by side. Returns null when writing fails — callers then
 * simply skip `--settings` injection.
 */
export function ensureClaudeStatusLineSettings(
	includeStatusLine = true,
	awsSsoRefresh = false,
	segment: StatusLineSegmentMode = "usage",
	artifactsOff = false,
): string | null {
	const base = awsSsoRefresh ? CLAUDE_BEDROCK_SSO_SETTINGS_PATH : CLAUDE_STATUSLINE_SETTINGS_PATH;
	const path = artifactsOff ? withoutArtifacts(base) : base;
	try {
		mkdirSync(RATE_LIMITS_DIR, { recursive: true });
		const dev3Bin = join(homedir(), ".dev3.0", "bin", "dev3");
		const desired = JSON.stringify(buildClaudeManagedSettings(dev3Bin, includeStatusLine, awsSsoRefresh, segment, artifactsOff));
		let current = "";
		try {
			current = readFileSync(path, "utf-8");
		} catch {
			// missing — will write below
		}
		if (current !== desired) writeFileSync(path, desired);
		return path;
	} catch (err) {
		log.warn("Failed to write claude managed settings file", { error: String(err) });
		return null;
	}
}

const isJson = (name: string) => name.endsWith(".json");

interface ClaudeDump {
	snapshot: AgentRateLimitSnapshot;
	/** Undefined when the wrapper that wrote it named none. */
	accountId: string | null | undefined;
	configDir: string | null;
	loginDigest: string | undefined;
}

const claudeDumps = new ChangedFiles<ClaudeDump>((text, { mtimeMs }) => {
	const parsed = JSON.parse(text) as {
		capturedAt?: number;
		accountId?: unknown;
		configDir?: unknown;
		loginDigest?: unknown;
		measuredAt?: unknown;
		payload?: unknown;
	};
	const reading = parseClaudeStatusLinePayload(parsed.payload, typeof parsed.capturedAt === "number" ? parsed.capturedAt : mtimeMs);
	return reading && {
		snapshot: withClaudeMeasurements(reading, parsed.measuredAt),
		accountId: parsed.accountId === null ? null : typeof parsed.accountId === "string" && parsed.accountId.trim() ? parsed.accountId : undefined,
		configDir: typeof parsed.configDir === "string" && parsed.configDir.trim() ? parsed.configDir : null,
		loginDigest: typeof parsed.loginDigest === "string" ? parsed.loginDigest : undefined,
	};
});

/** Parse the dump written by `dev3 statusline`. Null when absent/corrupt. */
export async function readClaudeSnapshot(
	dumpPath: string,
	source: { kind: "system" } | { kind: "managed"; accountId: string } | { kind: "pinned" },
	accounts: AccountsReading,
): Promise<AgentRateLimitSnapshot | null> {
	const dump = await claudeDumps.read(dumpPath);
	if (!dump) return null; // absent, torn or corrupt: keep whatever we knew before
	const { snapshot, configDir, loginDigest: savedDigest } = dump;
	try {
		// The legacy system file can carry the managed account that wrote it.
		const resolvedAccountId = source.kind === "system" ? dump.accountId : source.kind === "managed" ? source.accountId : null;
		const attributed = resolvedAccountId === undefined ? snapshot : { ...snapshot, accountId: resolvedAccountId };
		if (source.kind === "pinned" && !configDir) return null;
		if (configDir && !resolvedAccountId) {
			// Older wrappers wrote managed folders as pins. Other pins share a quota by login.
			const managed = managedClaudeAccountIdForConfigDir(configDir, DEV3_HOME);
			if (managed && !savedDigest) return { ...snapshot, accountId: managed };
			const identity = await accounts.identityIn(configDir);
			const currentDigest = claudeLoginDigest(identity);
			if (savedDigest && currentDigest && savedDigest !== currentDigest) return null;
			const owner = managed ?? await accounts.claudeAccountFor(identity, savedDigest);
			return owner ? { ...snapshot, accountId: owner } : { ...attributed, configDir };
		}
		if (savedDigest) {
			const dir = resolvedAccountId ? accounts.claudeDir(resolvedAccountId) : homedir();
			const currentDigest = claudeLoginDigest(await accounts.identityIn(dir));
			// Dropping a known limit on a failed identity read makes Auto treat the account as eligible.
			if (currentDigest && savedDigest !== currentDigest) return null;
		}
		return attributed;
	} catch {
		return null;
	}
}

/** One agy account dump each. Null when absent, corrupt, or without a usable bucket. */
const agyDumps = new ChangedFiles<AgentRateLimitSnapshot>((text, { path, mtimeMs }) => {
	const parsed = JSON.parse(text) as Record<string, unknown>;
	return parseAgyQuotaDump(
		{
			capturedAt: typeof parsed.capturedAt === "number" ? parsed.capturedAt : mtimeMs,
			email: typeof parsed.email === "string" && parsed.email ? parsed.email : null,
			planTier: typeof parsed.planTier === "string" && parsed.planTier ? parsed.planTier : null,
			quota: parsed.quota,
		},
		basename(path, ".json"),
	);
});

/** Drop a task's session dump once its agent exits: the file outlives the process by
 *  up to SESSION_STATS_RECENT_MS, and the card would keep reporting a session that is gone. */
export function forgetClaudeSessionDump(taskId: string, dir: string = CLAUDE_SESSION_STATS_DIR): void {
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(taskId)) return;
	try {
		rmSync(join(dir, `${taskId}.json`), { force: true });
	} catch {
		// the next statusLine render rewrites it anyway
	}
}

const sessionDumps = new ChangedFiles<AgentSessionStats>((text, { path, mtimeMs }) => {
	const parsed = JSON.parse(text) as { capturedAt?: unknown; accountId?: unknown; configDir?: unknown; payload?: unknown };
	const stats = parseClaudeSessionStats(parsed.payload, basename(path, ".json"), typeof parsed.capturedAt === "number" ? parsed.capturedAt : mtimeMs);
	if (!stats) return null;
	// The envelope identifies the login that wrote this session.
	if (typeof parsed.accountId === "string" && parsed.accountId) stats.accountId = parsed.accountId;
	if (typeof parsed.configDir === "string" && parsed.configDir) stats.configDir = parsed.configDir;
	return stats;
});

/** Every per-task session dump captured within SESSION_STATS_RECENT_MS, newest first. */
async function readClaudeSessionDumps(dir: string, now: number): Promise<AgentSessionStats[]> {
	const oldest = now - SESSION_STATS_RECENT_MS;
	const recent = (await filesIn(dir, isJson)).filter(({ mtimeMs }) => mtimeMs >= oldest);
	const sessions = await eachOf(recent, ({ path }) => sessionDumps.read(path));
	return sessions.filter((stats) => stats !== null && stats.capturedAt >= oldest).sort((a, b) => b!.capturedAt - a!.capturedAt) as AgentSessionStats[];
}

/** Statuses in which the task waits on the user, so an expiring cache is theirs to save. A hibernated task has no live cache. */
const AWAITING_USER_STATUSES: readonly TaskStatus[] = ["user-questions", "review-by-user"];

/** Attach board identity and drop sessions whose task is gone or finished. No cap:
 *  the Sessions screen lists them all, and the panel's attention strip bounds itself. */
export async function attachTaskIdentity(
	sessions: AgentSessionStats[],
	load: { projects: () => Promise<Project[]>; tasks: (project: Project) => Promise<Task[]> } = {
		projects: async () => [...(await loadProjects()), ...(await loadVirtualProjects())],
		tasks: loadTasks,
	},
): Promise<AgentSessionStats[]> {
	if (sessions.length === 0) return [];
	const wanted = new Set(sessions.map((s) => s.taskId));
	const found = new Map<
		string,
		{ title: string; seq: number; projectName: string; projectId: string; awaitingUser: boolean }
	>();
	let projects: Project[];
	try {
		projects = await load.projects();
	} catch (err) {
		log.warn("Session stats project lookup failed", { error: String(err) });
		return [];
	}
	for (const project of projects) {
		if (found.size === wanted.size) break;
		try {
			for (const task of await load.tasks(project)) {
				if (!wanted.has(task.id) || TERMINAL_STATUSES.includes(task.status)) continue;
				found.set(task.id, {
					title: getTaskTitle(task),
					seq: task.seq,
					projectName: project.name,
					projectId: project.id,
					awaitingUser: !task.hibernated && AWAITING_USER_STATUSES.includes(task.status),
				});
			}
		} catch (err) {
			// One unreadable board must not hide every other project's sessions.
			log.warn("Session stats task lookup failed", { projectId: project.id, error: String(err) });
		}
	}
	const out: AgentSessionStats[] = [];
	for (const s of sessions) {
		const task = found.get(s.taskId);
		if (!task) continue;
		out.push({
			...s,
			taskTitle: task.title,
			taskSeq: task.seq,
			projectName: task.projectName,
			projectId: task.projectId,
			awaitingUser: task.awaitingUser,
		});
	}
	return out;
}

function codexHomeRoot(): string {
	return process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
}

interface CodexSessionRoot {
	home: string;
	sessions: string;
	accountId: string | null;
}

/** Every codex session root to scan: the system login (~/.codex or $CODEX_HOME)
 *  plus each managed account's per-account CODEX_HOME — per-launch account
 *  injection scatters rollouts across those, so a single root would miss the
 *  latest session whenever it ran under a non-default account. */
function codexSessionRoots(managedHomes: readonly string[]): CodexSessionRoot[] {
	const managed = managedHomes.map((home) => ({ home, sessions: join(home, "sessions"), accountId: basename(home) }));
	const systemHome = codexHomeRoot();
	const system = managed.find((root) => root.home === systemHome) ?? { home: systemHome, sessions: join(systemHome, "sessions"), accountId: null };
	const roots = [system];
	for (const root of managed) {
		if (!roots.some((existing) => existing.home === root.home)) roots.push(root);
	}
	return roots;
}

async function listSortedDirs(dir: string): Promise<string[]> {
	const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

/**
 * Locate the most recently written rollout file. Sessions can span midnight
 * (a file named for yesterday may still be the live one), so pick by mtime
 * across the last few day directories rather than by filename alone.
 */
async function findLatestCodexRollout(root: string): Promise<FileFacts | null> {
	const dayDirs: string[] = [];
	scan: for (const year of (await listSortedDirs(root)).reverse()) {
		for (const month of (await listSortedDirs(join(root, year))).reverse()) {
			for (const day of (await listSortedDirs(join(root, year, month))).reverse()) {
				dayDirs.push(join(root, year, month, day));
				if (dayDirs.length >= CODEX_DAY_DIRS_TO_SCAN) break scan;
			}
		}
	}
	let newest: FileFacts | null = null;
	for (const dir of dayDirs) {
		for (const file of await filesIn(dir, (name) => name.startsWith("rollout-") && name.endsWith(".jsonl"))) {
			if (!newest || file.mtimeMs > newest.mtimeMs) newest = file;
		}
	}
	return newest;
}

/** The last limits in a rollout's tail. */
const codexRollouts = new ChangedFiles<AgentRateLimitSnapshot>((text) => extractCodexSnapshotFromRolloutLines(text.split("\n")), CODEX_TAIL_BYTES);

async function readCodexLiveSnapshot(root: CodexSessionRoot, now: number): Promise<AgentRateLimitSnapshot | null> {
	const key = root.accountId ?? "system";
	const attemptedAt = codexLiveAttemptedAt.get(key) ?? 0;
	if (now - attemptedAt < CODEX_LIVE_REFRESH_MS) return cachedCodexLiveSnapshots.get(key) ?? null;
	const existingRequest = codexLiveRequests.get(key);
	if (existingRequest) return existingRequest;
	codexLiveAttemptedAt.set(key, now);
	const request = fetchCodexRateLimitSnapshot(undefined, undefined, now, { CODEX_HOME: root.home })
		.then((snapshot) => {
			if (snapshot) cachedCodexLiveSnapshots.set(key, { ...snapshot, accountId: root.accountId });
			return cachedCodexLiveSnapshots.get(key) ?? null;
		})
		.finally(() => {
			codexLiveRequests.delete(key);
		});
	codexLiveRequests.set(key, request);
	return request;
}

function warnKimiOnce(providerId: string, kind: string, extra: Record<string, unknown> = {}): void {
	const marker = `${providerId}:${kind}`;
	if (kimiWarned.has(marker)) return;
	kimiWarned.add(marker);
	log.warn("Kimi usage read failed", { providerId, kind, ...extra });
}

const KIMI_FAILURE_KINDS = ["http", "parse", "request"];

function kimiConfigStamp(provider: CatalogProvider, apiKey: string): string {
	return createHash("sha256").update(`${provider.baseUrl?.trim()}\n${apiKey}`).digest("hex");
}

function forgetKimiProvider(id: string): void {
	cachedKimiSnapshots.delete(id);
	kimiAttemptedAt.delete(id);
	kimiRequests.delete(id);
	kimiConfigStamps.delete(id);
	for (const kind of KIMI_FAILURE_KINDS) kimiWarned.delete(`${id}:${kind}`);
}

async function requestKimiUsage(provider: CatalogProvider, apiKey: string, now: number): Promise<AgentRateLimitSnapshot | null> {
	try {
		const url = kimiUsageUrl(provider.baseUrl!);
		if (!url) throw new TypeError("invalid base URL");
		const res = await fetch(url, {
			headers: { Authorization: `Bearer ${apiKey}` },
			redirect: "error",
			signal: AbortSignal.timeout(KIMI_USAGE_TIMEOUT_MS),
		});
		if (!res.ok) {
			// A revoked key must not keep showing an old reading; other failures keep the last good one.
			const sameConfig = kimiConfigStamps.get(provider.id) === kimiConfigStamp(provider, apiKey);
			if ((res.status === 401 || res.status === 403) && sameConfig) cachedKimiSnapshots.delete(provider.id);
			warnKimiOnce(provider.id, "http", { status: res.status });
			return null;
		}
		// A 200 that is not JSON is a parse failure, not a failed request.
		const body: unknown = await res.json().catch(() => null);
		const snapshot = body === null ? null : parseKimiUsage(body, now);
		if (!snapshot) {
			warnKimiOnce(provider.id, "parse");
			return null;
		}
		for (const kind of KIMI_FAILURE_KINDS) kimiWarned.delete(`${provider.id}:${kind}`);
		return { ...snapshot, providerId: provider.id };
	} catch (err) {
		// Only the error's name: its message can carry the request URL.
		warnKimiOnce(provider.id, "request", { error: err instanceof Error ? err.name : "unknown" });
		return null;
	}
}

/** Starts a refresh when one is due; never waits for it — the fresh reading
 *  lands in the cache and reaches the next poll's report. */
function refreshKimiUsage(provider: CatalogProvider, apiKey: string, now: number): void {
	const id = provider.id;
	const stamp = kimiConfigStamp(provider, apiKey);
	if (kimiConfigStamps.get(id) !== stamp) {
		forgetKimiProvider(id);
		kimiConfigStamps.set(id, stamp);
	}
	if (now - (kimiAttemptedAt.get(id) ?? 0) < KIMI_USAGE_REFRESH_MS || kimiRequests.has(id)) return;
	kimiAttemptedAt.set(id, now);
	const request = requestKimiUsage(provider, apiKey, now)
		.then((snapshot) => {
			// A config change while this was in flight made the result stale.
			if (snapshot && kimiConfigStamps.get(id) === stamp) cachedKimiSnapshots.set(id, snapshot);
		})
		.finally(() => {
			if (kimiRequests.get(id) === request) kimiRequests.delete(id);
		});
	kimiRequests.set(id, request);
}

async function trackingEnabled(): Promise<boolean> {
	try {
		const settings = await loadSettings();
		return settings.agentRateLimitTracking !== false;
	} catch {
		return true;
	}
}

/** Prefer reported limits, then recency. Claude also reconciles active windows across folders. */
export function combineLoginSnapshots(existing: AgentRateLimitSnapshot, snapshot: AgentRateLimitSnapshot, now: number): AgentRateLimitSnapshot {
	const hadLimits = hasReportedLimits(existing);
	const hasLimits = hasReportedLimits(snapshot);
	if (hadLimits !== hasLimits) return hasLimits ? snapshot : existing;
	const incomingIsNewer = rateLimitActivityAt(snapshot) > rateLimitActivityAt(existing) || snapshot.capturedAt > existing.capturedAt;
	const current = incomingIsNewer ? snapshot : existing;
	return current.source === "claude" ? mergeClaudeWindows(current, incomingIsNewer ? existing : snapshot, now).snapshot : current;
}

// An undated reading inherits the last active deadline, so apply readings in capture order.
async function readClaudeSnapshotsInOrder(root: string, accountIds: ReadonlySet<string>, accounts: AccountsReading): Promise<AgentRateLimitSnapshot[]> {
	// Only the dump owner distinguishes concurrent sessions. Never substitute the registry's active account.
	const readings = [await readClaudeSnapshot(claudeDumpFilePath(null, root), { kind: "system" }, accounts)];
	readings.push(...await eachOf([...accountIds], (accountId) => readClaudeSnapshot(claudeDumpFilePath(accountId, root), { kind: "managed", accountId }, accounts)));
	const pins = (await filesIn(join(root, CLAUDE_PIN_DUMPS), isJson)).sort((a, b) => (a.path < b.path ? -1 : 1));
	readings.push(...await eachOf(pins, ({ path }) => readClaudeSnapshot(path, { kind: "pinned" }, accounts)));
	return readings.filter((reading) => reading !== null).sort((first, second) => first.capturedAt - second.capturedAt);
}

const SOURCE_ORDER: Record<AgentRateLimitSnapshot["source"], number> = { claude: 0, codex: 1, kimi: 2, agy: 3 };

export async function getAgentRateLimitsReport(): Promise<AgentRateLimitsReport> {
	const now = Date.now();
	if (!(await trackingEnabled())) {
		cachedReport = null;
		noteTerminalUsage([]);
		return { snapshots: [], generatedAt: now };
	}
	const byAccount = new Map<string, AgentRateLimitSnapshot>();
	const accounts = await readAccounts();
	const knownClaudeAccountIds = new Set(accounts.claudeDirs.map((dir) => basename(dir)));
	const addSnapshot = (snapshot: AgentRateLimitSnapshot | null): void => {
		if (!snapshot || !isRateLimitSnapshotRecent(snapshot, now)) return;
		if (snapshot.source === "claude" && snapshot.accountId && !knownClaudeAccountIds.has(snapshot.accountId)) return;
		const key = rateLimitLoginKey(snapshot);
		const existing = byAccount.get(key);
		byAccount.set(key, existing ? combineLoginSnapshots(existing, snapshot, now) : snapshot);
	};

	const claudeReadings = await readClaudeSnapshotsInOrder(RATE_LIMITS_DIR, knownClaudeAccountIds, accounts);
	claudeReadings.forEach(addSnapshot);

	for (const { path } of await filesIn(AGY_RATE_LIMITS_DIR, isJson)) addSnapshot(await agyDumps.read(path));

	// Codex sessions are naturally partitioned by CODEX_HOME. Enrich only roots
	// with a rollout written in the activity window; querying app-server itself
	// must not make an idle account look active.
	for (const root of codexSessionRoots(accounts.codexDirs)) {
		const latest = await findLatestCodexRollout(root.sessions);
		if (!latest || latest.mtimeMs < now - RATE_LIMIT_ACTIVITY_WINDOW_MS) continue;
		const read = await codexRollouts.read(latest.path);
		const rollout = read && { ...read, accountId: root.accountId };
		const live = await readCodexLiveSnapshot(root, now);
		const combined = mergeCodexRateLimitSnapshots(rollout, live);
		if (combined) {
			const parsedActivityAt = rollout ? rateLimitActivityAt(rollout) : 0;
			combined.activeAt = Math.max(Number.isFinite(parsedActivityAt) ? parsedActivityAt : 0, latest.mtimeMs);
			addSnapshot(combined);
		}
	}

	const usageProviders = (await readModelCatalog()).providers.filter(
		(p) => p.kind === "custom" && p.usageSource === "kimi-code" && p.baseUrl?.trim(),
	);
	const keys = usageProviders.length > 0 ? await readProviderKeys() : {};
	const tracked = usageProviders.filter((p) => keys[p.id]?.trim());
	for (const id of kimiConfigStamps.keys()) {
		if (!tracked.some((p) => p.id === id)) forgetKimiProvider(id);
	}
	for (const p of tracked) {
		refreshKimiUsage(p, keys[p.id].trim(), now);
		addSnapshot(cachedKimiSnapshots.get(p.id) ?? null);
	}

	// Any age: a folder no terminal used lately can still be signed in to a subscription dev3 Agent uses.
	const pinnedDirs = new Set(claudeReadings.flatMap(({ configDir }) => (configDir ? [configDir] : [])));
	noteTerminalUsage(await terminalLogins(accounts, pinnedDirs, byAccount));
	const sessions = await attachTaskIdentity(await readClaudeSessionDumps(CLAUDE_SESSION_STATS_DIR, now));
	let own: AgentRateLimitSnapshot[];
	const dev3Ids = await readHarnessAccountIds().catch(() => []);
	let pushes: number;
	do {
		pushes = dev3AgentPushes;
		own = await loadAllAccountLimits();
	} while (pushes !== dev3AgentPushes); // A push in between read newer limits than these.
	const report: AgentRateLimitsReport = {
		...joinedUsage(own, dev3Ids, now),
		sessions,
		usageProviders: usageProviders.map((p) => ({
			id: p.id,
			label: providerDisplayName(p),
			source: "kimi-code",
			...(keys[p.id]?.trim() ? {} : { missingKey: true }),
		})),
		generatedAt: now,
	};
	cachedReport = report;
	return report;
}

/** Every terminal login with the subscription it spends, plus the readings of logins that are gone. */
async function terminalLogins(accounts: AccountsReading, pinnedDirs: ReadonlySet<string>, byAccount: ReadonlyMap<string, AgentRateLimitSnapshot>): Promise<LoginUsage[]> {
	const claude = async (dir: string, accountId: string | null, configDir?: string) => ({
		login: { source: "claude" as const, accountId, ...(configDir ? { configDir } : {}) },
		subscription: accountId && accounts.claudeApiIds.has(accountId) ? null : claudeSubscriptionKey(await accounts.identityIn(dir)),
	});
	const known = await Promise.all([
		claude(homedir(), null),
		...accounts.claudeDirs.map((dir) => claude(dir, basename(dir))),
		...[...pinnedDirs].map((dir) => claude(dir, null, dir)),
		...codexSessionRoots(accounts.codexDirs).map(async ({ home, accountId }) => ({ login: { source: "codex" as const, accountId }, subscription: codexLoginKey(await accounts.codexIdentityIn(home)) })),
	]);
	const left = new Map(byAccount);
	const logins: LoginUsage[] = known.map((each) => {
		const key = rateLimitLoginKey(each.login);
		const own = left.get(key) ?? null;
		left.delete(key);
		return { ...each, own };
	});
	return [...logins, ...[...left.values()].map((own) => ({ login: own, subscription: null, own }))];
}

/** The terminal logins and dev3 Agent's accounts, each with the freshest figures of its subscription. `own`: dev3 Agent's readings, at any age. */
function joinedUsage(own: AgentRateLimitSnapshot[], accountIds: readonly string[], now: number): Required<Pick<AgentRateLimitsReport, "snapshots" | "dev3Agent">> {
	const root = defaultHarnessAccountsRoot();
	const read = new Set(own.map((snapshot) => rateLimitLoginKey(snapshot)));
	const dev3: LoginUsage[] = own.map((snapshot) => ({ login: snapshot, subscription: harnessSubscriptionKeys(root, snapshot.accountId!)[snapshot.providerId!] ?? null, own: snapshot }));
	for (const accountId of accountIds) {
		for (const [providerId, subscription] of Object.entries(harnessSubscriptionKeys(root, accountId))) {
			const login = { source: providerId === "anthropic" ? "claude" as const : "codex" as const, accountId, providerId };
			if (!read.has(rateLimitLoginKey(login))) dev3.push({ login, subscription, own: null });
		}
	}
	const joined = joinSubscriptionUsage([...terminalUsage(), ...dev3], now).map((snapshot) => withElapsedResets(snapshot, now));
	const mine = new Set(dev3.map(({ login }) => rateLimitLoginKey(login)));
	const isDev3 = (snapshot: AgentRateLimitSnapshot) => mine.has(rateLimitLoginKey(snapshot));
	return {
		snapshots: joined.filter((snapshot) => !isDev3(snapshot)).sort((a, b) => SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source] || rateLimitActivityAt(b) - rateLimitActivityAt(a)),
		dev3Agent: joined.filter(isDev3),
	};
}

let dev3AgentPushes = 0;

/** Shows a change in the dev3 Agent accounts' stored limits now, not at the next poll. */
export function pushDev3AgentLimits(): void {
	dev3AgentPushes++;
	if (!cachedReport || !pushMessageFn) return;
	const report = { ...cachedReport, ...joinedUsage(readAllAccountLimits(), registeredHarnessAccountIds(), Date.now()) };
	const key = reportKey(report);
	if (key === reportKey(cachedReport)) return;
	cachedReport = report;
	lastPushedKey = key;
	pushMessageFn("agentRateLimitsUpdated", cachedReport);
}

/** Change-detection key: pushes happen only when the meaningful bits move. */
function reportKey(report: AgentRateLimitsReport): string {
	return [...report.snapshots, ...(report.dev3Agent ?? [])]
		.map(
			(s) =>
				`${rateLimitLoginKey(s)}:${s.capturedAt}:${s.activeAt ?? ""}:${s.windows.map((w) => `${w.id}=${w.expired ? "?" : w.usedPercent}@${w.resetsAt}@${w.measuredAt ?? ""}`).join(",")}:${s.creditsBalance}:${s.monthlyCredits ? `${s.monthlyCredits.used}/${s.monthlyCredits.limit}@${s.monthlyCredits.resetsAt}` : ""}:${s.spendLimit ? `${s.spendLimit.usedUsd}/${s.spendLimit.limitUsd}/${s.spendLimit.period}` : ""}`,
		)
		.join("|")
		.concat(
			"@",
			(report.usageProviders ?? []).map((p) => `${p.id}:${p.label}:${p.missingKey ?? ""}`).join("|"),
			"#",
			(report.sessions ?? [])
				.map((s) => `${s.taskId}:${s.projectId}:${s.capturedAt}:${s.taskTitle}:${s.awaitingUser}:${s.cache?.warm}:${s.cache?.expiresAt}`)
				.join("|"),
		);
}

const tracedPoll = () => traceJob("rate-limit poll", poll);

async function poll() {
	try {
		if (!pushMessageFn) return;
		const report = await getAgentRateLimitsReport();
		const key = reportKey(report);
		if (key !== lastPushedKey) {
			lastPushedKey = key;
			pushMessageFn("agentRateLimitsUpdated", report);
		}
	} catch (err) {
		log.error("Rate-limit poll cycle failed", { error: String(err) });
	} finally {
		pollTimer = setTimeout(tracedPoll, POLL_INTERVAL_MS);
	}
}

export function startRateLimitMonitor(push: PushMessageFn): void {
	pushMessageFn = push;
	log.info("Rate-limit monitor started", { intervalMs: POLL_INTERVAL_MS });
	pollTimer = setTimeout(tracedPoll, 3_000); // first read shortly after startup
}

export function stopRateLimitMonitor(): void {
	if (pollTimer) {
		clearTimeout(pollTimer);
		pollTimer = null;
	}
	pushMessageFn = null;
	lastPushedKey = "";
	cachedReport = null;
	noteTerminalUsage([]);
	cachedCodexLiveSnapshots.clear();
	codexLiveAttemptedAt.clear();
	codexLiveRequests.clear();
	cachedKimiSnapshots.clear();
	kimiAttemptedAt.clear();
	kimiRequests.clear();
	kimiConfigStamps.clear();
	kimiWarned.clear();
}

/** Last computed report (may be null before the first poll/RPC). */
export function getCachedRateLimitsReport(): AgentRateLimitsReport | null {
	return cachedReport;
}
