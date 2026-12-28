import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setOwnHarnessEnabled } from "../../harness-visibility";
import type { HarnessAccountWorker } from "../account-worker";
import { harnessBoardMove, type HarnessTurnChange, SUBAGENT_AWS_REASON } from "../board";
import { type ConversationDeps, HarnessConversations } from "../conversation";
import { markDev3HostThread } from "../lock";
import type { HarnessTurnRequest, HarnessTurnResult } from "../protocol";
import type { HarnessSubagentHost } from "../subagents";
import { fixedRoutes } from "./fixtures/fixed-routes";

markDev3HostThread();
let home: string;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dev3-subagent-aws-"));
	setOwnHarnessEnabled(true);
});
afterEach(() => {
	setOwnHarnessEnabled(false);
	rmSync(home, { recursive: true, force: true });
});

it("calls the user to a subagent's ended AWS session, keeps the card on them past the parent's turn, and wakes no parent", async () => {
	const project = { id: "p1", path: "/projects/app" };
	const task = { id: "t1", worktreePath: join(home, "wt"), accountId: "acc-1" };
	mkdirSync(task.worktreePath);
	const board: HarnessTurnChange[] = [];
	const parents: string[] = [];
	const waits: { runId: string; accountId: string; subagent?: true }[] = [];
	let endParent!: () => void;
	let children = 0;
	const result = (request: HarnessTurnRequest, over: Partial<HarnessTurnResult> = {}): HarnessTurnResult => ({ runId: request.runId, outcome: "settled", extensionErrors: [], piVersion: "1.7.0", contextMessages: 1, lastText: "ok", activeTools: ["bash"], durationMs: 1, promptSent: true, ...over });
	const worker = {
		piVersion: "1.7.0", models: async () => [{ provider: "fake", id: "m", name: "M" }], abort: () => {}, steer: () => true, showConfirm: () => {},
		runTurn: async (request: HarnessTurnRequest, ...hosts: unknown[]) => {
			if (request.subagent) return ++children === 1 ? result(request, { outcome: "error", lastText: "", failure: { kind: "sign-in", provider: "amazon-bedrock", credential: "api_key", phase: "before-reply", session: "aws-sso" } }) : result(request);
			parents.push(request.prompt);
			if (parents.length === 1) {
				// `runTurn`'s tenth argument, the request included.
				await (hosts[8] as HarnessSubagentHost)({ toolCallId: "c1", params: { task: "look", role: "worker", label: "child" } });
				await new Promise<void>((resolve) => (endParent = resolve));
			}
			return result(request);
		},
	} as unknown as HarnessAccountWorker;
	const chats = new HarnessConversations({
		dev3Home: home,
		harnessAccounts: async () => ({ accounts: [{ id: "acc-1", label: "A", signedIn: true }], activeId: "acc-1" }),
		defaultModel: () => ({ provider: "fake", id: "m" }),
		saveAccount: async () => {},
		account: async (id: string) => ({ id, agentDir: home }),
		worker: () => worker,
		push: () => {},
		bundledPiVersion: () => "1.7.0",
		turnStatus: async (_ids: unknown, change: HarnessTurnChange) => void board.push(change),
		reconcile: async () => {},
		liveTask: async () => task,
		reloadTask: async () => task,
		subagentRoutes: { chat: () => fixedRoutes(async () => worker), userSpoke: () => {} },
		awsSessionEnded: (_ids: unknown, run: (typeof waits)[number]) => void waits.push(run),
	} as unknown as ConversationDeps);
	await chats.send(project, task as never, "go");
	await vi.waitFor(() => expect(waits).toMatchObject([{ accountId: "contract", subagent: true }]));
	expect(board).toContainEqual({ kind: "setup", reason: SUBAGENT_AWS_REASON });
	endParent();
	await vi.waitFor(() => expect(board.some(({ kind }) => kind === "ended")).toBe(true));
	expect(harnessBoardMove(board.find(({ kind }) => kind === "ended")!, "user-questions")).toEqual({ status: "user-questions" });
	expect(parents).toHaveLength(1);

	expect(chats.resumeSubagentAwsSignIn(task as never, waits[0].runId, "contract")).toBe(true);
	await vi.waitFor(() => expect(parents).toHaveLength(2));
	expect(board).toContainEqual({ kind: "setup-closed", reasons: [SUBAGENT_AWS_REASON] });
	expect(children).toBe(2);
});
