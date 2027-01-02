/**
 * How a subagent goes on after its dev3, or the process it ran in, is gone: from its session, by the same ways a chat
 * has (`planned-restart.ts`, `continuation.ts`). A call without a result is never made again here: the subagent is told
 * and looks for itself. decisions/2026/12/27/subagents-go-on-after-a-restart.md
 */
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { copied } from "./subagent-fork";
import { cutCalls, sessionStamp, worktreeIdentity } from "./continuation";
import { type HarnessTurnRequest, SUBAGENT_DIR } from "./protocol";
import { MAX_RETRIES } from "./retry";
import { ADDS_NOTHING } from "./session-path";
import type { RunningSubagent, SentMessage } from "./subagent-running";
import { findHarnessSessionFile } from "./transcript";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

/** What a run's session says it did. */
export interface SubagentWork {
	toolCalls: number;
	/** The last words it said, whether or not they were its answer. */
	said: string;
	/** Calls nobody knows the outcome of. */
	cut: string[];
}

export type SubagentResume =
	/** `more`: what its turn starts from instead of its task. */
	| { how: "goes-on"; more: Partial<HarnessTurnRequest>; messages: SentMessage[]; wallMs: number; toolCalls: number; again?: string }
	/** It had answered: only the record of it is missing. */
	| { how: "done"; answer: string; messages: SentMessage[]; toolCalls: number }
	| { how: "refused"; why: string };

type Message = Extract<SessionEntry, { type: "message" }>["message"];

function textOf(message: Message): string {
	const { content } = message as { content?: unknown };
	return typeof content === "string" ? content : Array.isArray(content) ? (content as { type: string; text?: string }[]).flatMap((block) => (block.type === "text" ? [block.text ?? ""] : [])).join("") : "";
}

/** The branch the session stands on, oldest first; a line cut in half at its end is left out. */
function branchOf(text: string): SessionEntry[] {
	const byId = new Map<string, SessionEntry>();
	let leaf: string | undefined;
	for (const line of text.split("\n")) {
		if (!line) continue;
		try {
			const entry = JSON.parse(line) as SessionEntry;
			if ((entry as { type: string }).type === "session" || !entry.id) continue;
			byId.set(entry.id, entry);
			leaf = entry.id;
		} catch {
			// The worker checks the file itself before it goes on in it.
		}
	}
	const branch: SessionEntry[] = [];
	for (let entry = leaf ? byId.get(leaf) : undefined; entry; entry = entry.parentId ? byId.get(entry.parentId) : undefined) branch.push(entry);
	return branch.reverse();
}

const since = (branch: SessionEntry[], began: string) => branch.filter((entry) => Date.parse(entry.timestamp) >= Date.parse(began) && !(entry.type === "message" && copied(entry.message)));

export const subagentWork = (session: string, began: string): SubagentWork => workOf(since(branchOf(session), began));

function workOf(own: SessionEntry[]): SubagentWork {
	const replies = own.flatMap((entry) => (entry.type === "message" && entry.message.role === "assistant" ? [entry.message] : []));
	return {
		toolCalls: replies.reduce((sum, reply) => sum + reply.content.filter((block) => block.type === "toolCall").length, 0),
		said: replies.map(textOf).filter((text) => text.trim()).pop() ?? "",
		cut: cutCalls(own),
	};
}

/** For its parent, when it cannot go on. */
export function workDone({ toolCalls, cut }: SubagentWork): string {
	if (!toolCalls) return "It had made no tool call";
	return `It had made ${toolCalls} tool call${toolCalls === 1 ? "" : "s"}${cut.length ? `. Nobody knows whether ${cut.length === 1 ? "this one" : "these"} took effect: ${cut.join("; ")}` : ", and all of them had finished"}`;
}

export async function subagentResume(dir: string, saved: RunningSubagent, options: { cwd: string; foreignCode: boolean; /** The ends of its own commands it has not heard of. */ commandEnds: () => Promise<string> }): Promise<SubagentResume> {
	const { began, messages, planned, request } = saved;
	const paused = !!planned || !!saved.waits || !!saved.awsSignIn || !!saved.limit;
	if (!saved.worktree || worktreeIdentity(options.cwd) !== saved.worktree) return { how: "refused", why: "the task's worktree is another one now" };
	if (options.foreignCode && !paused) return { how: "refused", why: "work on someone else's code does not go on by itself after a crash" };
	if (!paused && !saved.quit && saved.losses >= MAX_RETRIES) return { how: "refused", why: `it was cut off ${saved.losses + 1} times in a row` };
	// The worker checks the session against the point, byte by byte, before anything runs.
	if (planned) return { how: "goes-on", more: { planned }, messages, wallMs: saved.wallMs, toolCalls: saved.toolCalls };

	const file = findHarnessSessionFile(join(dir, SUBAGENT_DIR), request.sessionId);
	const [branch, seenAt] = file ? [branchOf(await readFile(file, "utf8")), (await stat(file)).mtimeMs] : [[], 0];
	const own = since(branch, began);
	const wallMs = paused ? saved.wallMs : Math.max(1_000, saved.wallMs - Math.max(0, seenAt - Date.parse(saved.since)));
	const prompt = own.findIndex((entry) => entry.type === "message" && entry.message.role === "user");
	// pi stores the task before it asks the model, so nothing has run and nothing was asked.
	if (prompt < 0) {
		if (saved.awsSignIn && saved.toolCalls) return { how: "refused", why: "its earlier work cannot be verified" };
		if (file && !request.subagent?.continues) {
			if (branch.some((entry) => entry.type === "message" && !copied(entry.message))) return { how: "refused", why: "its session is not the one it was started with" };
			await rm(file, { force: true });
		}
		return { how: "goes-on", more: {}, messages, wallMs, toolCalls: 0 };
	}
	const tail = own.slice(prompt + 1);
	const told = tail.flatMap((entry) => (entry.type === "message" && entry.message.role === "user" ? [textOf(entry.message)] : []));
	const users = told.length;
	const took = (text: string) => {
		const at = told.indexOf(text);
		if (at >= 0) told.splice(at, 1);
		return at >= 0;
	};
	const heard = saved.again === undefined || took(saved.again);
	const unread = messages.filter((message) => !message.read && !took(message.text));
	const { toolCalls, cut } = workOf(own);
	const goesOn = { how: "goes-on" as const, messages: unread, wallMs, toolCalls };
	const withMessage = (text: string) => ({ ...goesOn, more: { prompt: text, images: undefined }, again: text });
	const last = [...tail].reverse().find((entry) => !ADDS_NOTHING.has(entry.type) && (entry.type === "message" || entry.type === "custom_message"));
	const reply = last?.type === "message" && last.message.role === "assistant" ? last.message : undefined;
	if (saved.awsSignIn && (reply?.stopReason !== "error" || cut.length || toolCalls < saved.toolCalls)) {
		return { how: "refused", why: "the failed request or its earlier steps cannot be verified" };
	}
	if (reply && reply.stopReason !== "error" && reply.stopReason !== "aborted" && !reply.content.some((block) => block.type === "toolCall")) {
		if (!heard) return withMessage(saved.again as string);
		const ends = await options.commandEnds();
		return ends ? withMessage(ends) : { how: "done", answer: textOf(reply), messages: unread, toolCalls };
	}
	if (reply?.stopReason === "error") return { ...goesOn, more: { goOn: { since: began }, retries: MAX_RETRIES } };
	const entry = own[prompt];
	return {
		...goesOn,
		more: { resumeEntryId: entry.id, continuation: { entryId: entry.id, ...(users ? { steers: Array.from({ length: users }, (_, index) => `told-${index}`) } : {}), leaf: branch[branch.length - 1].id, file: sessionStamp(file as string) as string, worktree: saved.worktree } },
	};
}
