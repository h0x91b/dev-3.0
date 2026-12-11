/**
 * Messages between the host (main thread, `account-worker.ts`) and one account's harness
 * worker (`src/bun/workers/harness-worker.ts`). Plain data only: they cross `postMessage`.
 * Design: `decisions/2026/12/09/own-harness-design.md`, D1.
 */

/** One harness turn: one user message, run to settle, then everything task-specific is dropped. */
export interface HarnessTurnRequest {
	/** Unique per turn; names the turn in events, abort and the result. */
	runId: string;
	taskId: string;
	/** The task's worktree. */
	cwd: string;
	/** Where pi's session JSONL lives (D2: `<projectDataDir>/harness/<taskId>/`). */
	sessionDir: string;
	/** pi session id; the same id resumes the same session file. */
	sessionId: string;
	prompt: string;
	/** Omitted: pi's own default from the account's settings. */
	model?: { provider: string; id: string };
	/** Branch code from someone else (a PR review): the project is never trusted. */
	foreignCode: boolean;
	/** The account's saved trust decision for this project; ignored for foreign code. Default false. */
	projectTrusted?: boolean;
	/** Extra env for the agent's bash only (DEV3_TASK_ID and the like). */
	taskEnv: Record<string, string>;
	/** The user's enabled pi extensions (trusted tier), loaded by pi's jiti. */
	extensionPaths?: string[];
	appendSystemPrompt?: string[];
	/** pi's `defaultTools` setting, e.g. `["+codemode"]`. */
	defaultTools?: string[];
}

export type HarnessTurnOutcome =
	/** `prompt()` resolved: the run settled, or an extension handled the input. */
	| "settled"
	/** Aborted on request and `abort()` returned. */
	| "aborted"
	/** `abort()` never returned (a hung extension); the session was dropped without waiting. */
	| "interrupted"
	/** Setup or the run failed; `error` says why. */
	| "error";

export interface HarnessTurnResult {
	runId: string;
	outcome: HarnessTurnOutcome;
	error?: string;
	/** Extensions that failed to load. A non-empty list fails the turn before it prompts. */
	extensionErrors: string[];
	piVersion: string;
	/** `version` of the session file header, for D2's version refusal. */
	sessionHeaderVersion?: number;
	sessionFile?: string;
	/** Messages in the session's context after the turn. */
	contextMessages: number;
	lastStopReason?: string;
	lastText: string;
	activeTools: string[];
	durationMs: number;
}

/** A pi session event, projected to plain data (`projectSessionEvent`). */
export type HarnessEvent = { type: string } & Record<string, unknown>;

export type HostToWorker =
	| { op: "turn"; request: HarnessTurnRequest }
	| { op: "abort"; runId: string; graceMs: number };

export type WorkerToHost =
	| { type: "event"; runId: string; event: HarnessEvent }
	| { type: "result"; runId: string; result: HarnessTurnResult }
	/** An error outside any turn (an extension's stray timer). The worker keeps running. */
	| { type: "stray-error"; error: string };

/** The worker's static configuration, passed once as `workerData`. */
export interface HarnessWorkerData {
	/** Absolute path of the bundled pi chunk (`harness/pi-sdk.js`), or of pi-entry.ts in tests. */
	chunkPath: string;
	/** The account's pi config dir (`PI_CODING_AGENT_DIR`). */
	agentDir: string;
	/** The chunk's own copy of QuickJS (codemode); absent when pi runs from node_modules. */
	quickjsWasmPath?: string;
}
