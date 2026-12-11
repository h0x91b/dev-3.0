// Message shapes between the S0 spike probe (main thread) and src/bun/workers/harness-worker.ts.
export interface HarnessTurnOptions {
	agentDir: string;
	cwd: string;
	sessionDir: string;
	sessionId: string;
	prompt: string;
	modelId: string;
	extPaths?: string[];
	codemode?: boolean;
	abortAfterMs?: number;
}

export interface HarnessTurnResult {
	outcome: string;
	ms: number;
	abortMs?: number;
	events: Record<string, number>;
	toolResults: string[];
	extErrors: string[];
	contextMessages: number;
	lastStop?: string;
	lastText: string;
	sessionFile?: string;
	tools: string[];
}

export type HarnessWorkerRequest =
	| { id: number; op: "load"; chunkPath: string }
	| { id: number; op: "turn"; options: HarnessTurnOptions }
	| { id: number; op: "mem" };

export type HarnessWorkerReply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };
