import { dirname, join, resolve } from "node:path";
import { realpathSync } from "node:fs";
import type { TaskStatus } from "../../shared/types";
import type { ExtensionDevEvent } from "../../shared/extension-dev";
import { formatExtensionDevEvent } from "../../shared/extension-dev";
import { BUILD_COMMIT } from "../../shared/build-info.generated";
import { buildSignInLink } from "../../shared/remote-sign-in-link";
import { cliTransportFor, startCliListener } from "../cli-listener";
import { headlessViewsCandidates, readBundleSidecarViewsDir, resolveHeadlessViews } from "../headless-views";
import { getConnectedClientCount, getServerPort, pushToBrowserClients, startRemoteAccessServer } from "../remote-access-server";
import { handlers, setPushMessage } from "../rpc-handlers";
import { type ButtonReplyResult, buttonReplyText } from "../../shared/extension-reply";
import { answeringExtension, ButtonReplies } from "../button-replies";
import { devButtonReply, devConversation, devHistoryPage, devUserMessage } from "./conversation";
import { FIXTURE_PROJECT_ID, moveFixtureTask, seedFixtureBoard } from "./fixture";
import { EXTENSION_DEV_ANSWERS, extensionDevRefusal, isExtensionDevRpc } from "./rpc-policy";
import { assertExtensionDevScope, extensionDevOrigin } from "./scope";
import { ExtensionDevSession } from "./session";

/**
 * The process behind `dev3 extension dev`: dev3's own UI over HTTP on 127.0.0.1, a synthetic board and one
 * extension. It starts no poller, tunnel, terminal or agent, and `rpc-policy.ts` refuses whatever would.
 */
const POLL_MS = 250;

export interface ExtensionDevHostOptions {
	root: string;
	source: string;
	json: boolean;
	/** The author's own messages for the sample conversation, or null for dev3's. */
	conversation: string | null;
}

function resolveViews(): string | null {
	if (process.env.DEV3_VIEWS_DIR) return process.env.DEV3_VIEWS_DIR;
	const execDir = dirname(realpathSync(process.execPath));
	const candidates = headlessViewsCandidates({ execDir, sidecarViewsDir: readBundleSidecarViewsDir(execDir, BUILD_COMMIT), moduleDir: resolve(import.meta.dir, ".."), cwd: process.cwd() });
	return resolveHeadlessViews(candidates)?.viewsDir ?? null;
}

function locateSyntaxError(source: string): string | null {
	try {
		new Bun.Transpiler({ loader: "js" }).transformSync(source);
		return null;
	} catch (error) {
		const parts = error instanceof AggregateError ? error.errors : [error];
		const first = parts[0] as { message?: string; position?: { line: number; column: number } | null } | undefined;
		return first?.position ? `index.js:${first.position.line}:${first.position.column}: ${first.message ?? "syntax error"}` : null;
	}
}

const buttonReplies = new ButtonReplies();

/** The same checks as in a real chat, so an author meets the same refusals; the words only join the sample. */
async function pressButton({ projectId, taskId, itemId, text: said }: { projectId: string; taskId: string; itemId: string; text: string }): Promise<ButtonReplyResult> {
	const text = buttonReplyText(said);
	if (!text) return { sent: false, reason: "bad-text" };
	const extension = await answeringExtension(itemId);
	if (!extension) return { sent: false, reason: "failed" };
	const sent = await buttonReplies.press(taskId, extension.id, text, async () => devButtonReply(extension, text));
	if (!sent) return { sent: false, reason: "too-many" };
	pushToBrowserClients("harnessConversationEvent", { projectId, taskId, runId: "", kind: "restarted" });
	return { sent: true };
}

async function answer(method: string, params: unknown, conversation: string | null): Promise<unknown> {
	if (method === "getHarnessConversation") return devConversation(conversation);
	if (method === "getHarnessHistoryPage") return devHistoryPage(conversation, params as Parameters<typeof devHistoryPage>[1]);
	if (method === "findHarnessUserMessage") return devUserMessage(conversation, params as Parameters<typeof devUserMessage>[1]);
	if (method === "sendHarnessButtonReply") return pressButton(params as Parameters<typeof pressButton>[0]);
	if (method === "moveTask") {
		const task = await moveFixtureTask(params as { taskId: string; newStatus: TaskStatus });
		pushToBrowserClients("taskUpdated", { projectId: FIXTURE_PROJECT_ID, task });
		return task;
	}
	if (Object.prototype.hasOwnProperty.call(EXTENSION_DEV_ANSWERS, method)) return EXTENSION_DEV_ANSWERS[method as keyof typeof EXTENSION_DEV_ANSWERS];
	if (!isExtensionDevRpc(method)) throw extensionDevRefusal(method);
	return (handlers as unknown as Record<string, (params: unknown) => Promise<unknown>>)[method](params);
}

/** Resolves once the host serves; it then lives until the process is told to stop. */
export async function runExtensionDevHost({ root, source, json, conversation }: ExtensionDevHostOptions): Promise<void> {
	assertExtensionDevScope(root);
	const views = resolveViews();
	if (!views) throw new Error("dev3's UI files were not found next to this binary; from a source checkout run `bun run build` first");
	process.env.DEV3_VIEWS_DIR = views;
	const print = (event: ExtensionDevEvent) => void process.stdout.write(formatExtensionDevEvent(event, json));
	// The first version is read before the URL is printed, so the URL can name its view; its events wait for that.
	let held: ExtensionDevEvent[] | null = [];
	const emit = (event: ExtensionDevEvent) => (held ? void held.push(event) : print(event));

	await devConversation(conversation);
	const { conversationTaskId } = await seedFixtureBoard(root);
	setPushMessage((name, payload) => pushToBrowserClients(name as string, payload));
	const session = new ExtensionDevSession({
		source,
		emit,
		windows: getConnectedClientCount,
		reload: () => pushToBrowserClients("reloadWindow", {}),
		locateSyntaxError,
	});
	await startRemoteAccessServer({ rpcHandler: (method: string, params: unknown) => answer(method, params, conversation), getPtyPort: () => 0, registerBackpressureProbe: () => () => {} });
	const listener = startCliListener({
		socketsDir: join(root, "s"),
		pid: process.pid,
		hostTaskId: null,
		transport: cliTransportFor(process.platform),
		handle: async (request) => {
			if (request.method !== "extension.status") return { id: request.id, ok: false, error: `${request.method} is not available in dev3 extension dev; only \`dev3 extension status\` is` };
			return { id: request.id, ok: true, data: await session.status() };
		},
	});

	await session.start();
	const url = new URL(extensionDevOrigin(getServerPort()));
	if (session.targetViewId || !session.drawsInConversation) {
		url.searchParams.set("project", FIXTURE_PROJECT_ID);
		if (session.targetViewId) url.searchParams.set("view", session.targetViewId);
	} else {
		// Without a board in the URL the window opens where it was last, which this makes the conversation.
		await handlers.saveLastRoute({ route: JSON.stringify({ screen: "task", projectId: FIXTURE_PROJECT_ID, taskId: conversationTaskId }) });
	}
	print({
		event: "ready",
		url: buildSignInLink(url.toString(), process.env.DEV3_REMOTE_STATIC_CODE ?? ""),
		status: `DEV3_CLI_SOCKET='${listener.endpoint}' dev3 extension status --wait`,
		root,
		watching: source,
	});
	const early = held;
	held = null;
	early.forEach(print);

	// One poll at a time: a slow disk delays the next reading instead of stacking them.
	for (;;) {
		await Bun.sleep(POLL_MS);
		await session.tick();
	}
}
