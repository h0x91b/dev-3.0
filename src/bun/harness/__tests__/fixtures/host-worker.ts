/**
 * dev3's host the way the Electrobun desktop app runs it: inside a Worker (electrobun/dist/main.js starts the
 * app with `new Worker(appEntrypoint)`), so `isMainThread` is false. Sends one message through the real
 * conversation service, account worker and pi, and posts back what happened.
 */
import { isMainThread } from "node:worker_threads";
import type { HarnessConversationEvent } from "../../../../shared/harness-conversation";
import { setOwnHarnessEnabled } from "../../../harness-visibility";
import { HarnessAccountWorker } from "../../account-worker";
import { HarnessConversations } from "../../conversation";
import { configureHarnessRuntime } from "../../runner";

export interface HostWorkerInput {
	/** Boot the way the app does (`configureHarnessRuntime`), or skip it like a harness worker would. */
	boot: boolean;
	dev3Home: string;
	agentDir: string;
	worktree: string;
	workerPath: string;
	chunkPath: string;
	quickjsWasmPath?: string;
}

export interface HostWorkerOutput {
	isMainThread: boolean;
	error?: string;
	messages: { role: string; text: string }[];
	pushes: string[];
}

declare const self: { onmessage: (event: { data: HostWorkerInput }) => void; postMessage: (output: HostWorkerOutput) => void };

self.onmessage = async ({ data }) => {
	if (data.boot) configureHarnessRuntime(data.dev3Home);
	setOwnHarnessEnabled(true);
	const worker = new HarnessAccountWorker({
		accountId: "host",
		agentDir: data.agentDir,
		workerPath: data.workerPath,
		chunkPath: data.chunkPath,
		quickjsWasmPath: data.quickjsWasmPath,
	});
	const pushes: HarnessConversationEvent[] = [];
	const conversations = new HarnessConversations({
		// The fixtures run on a fixed account; nothing is stored.
		saveAccount: async () => {},
		dev3Home: data.dev3Home,
		harnessAccounts: async () => ({ accounts: [{ id: "host", label: "Host", email: null, signedIn: true }], activeId: null }),
		defaultModel: () => ({ provider: "fake", id: "fake-text" }),
		account: async (id) => ({ id, agentDir: data.agentDir }),
		worker: () => worker,
		push: (event) => pushes.push(event),
		bundledPiVersion: () => null,
		turnStatus: async () => {},
		reconcile: async () => {},
		liveTask: async () => null,
	});
	const project = { id: "p-host", path: `${data.dev3Home}/project` };
	const task = { id: "t-host", worktreePath: data.worktree, accountId: "host" };
	const output: HostWorkerOutput = { isMainThread, messages: [], pushes: [] };
	try {
		await conversations.send(project, task, "from the host worker");
		const deadline = Date.now() + 60_000;
		while (!pushes.some((push) => push.kind === "turn-ended")) {
			if (Date.now() > deadline) throw new Error("the turn never ended");
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		output.messages = (await conversations.conversation(project, task)).messages.map((message) => ({
			role: message.role,
			text: message.role === "user" ? message.text : message.role === "compaction" ? "" : message.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join(""),
		}));
	} catch (error) {
		output.error = String((error as Error)?.message ?? error);
	}
	output.pushes = pushes.map((push) => (push.kind === "turn-ended" ? `turn-ended:${push.outcome}` : push.kind));
	await worker.terminate();
	self.postMessage(output);
};
