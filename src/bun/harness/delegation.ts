/**
 * When the meter line says to hand the digging to a subagent: at the start of a turn in a large chat, and once a turn
 * after searches and reads put enough into the conversation while no subagent was started. Read from the session's
 * branch, so a restart or a compaction keeps it; the words go into the call's stamp, so a sent line never changes.
 * decisions/2026/12/24/delegate-before-the-dig-in-large-chats.md
 */
import { type CountedMessage, type CountModel, messageParts } from "./context-tokens";
import { SUBAGENT_TOOL } from "./protocol";

/** A context this big costs more to send again, even cached, than a whole subagent costs to start. */
export const LARGE_CHAT = 150_000;
/** Tokens of search and read results in one turn before the hint; in a large chat, what a subagent's start, brief and answer cost. */
export const diggingThreshold = (chatTokens: number): number => (chatTokens >= LARGE_CHAT ? 10_000 : 20_000);

const READING_TOOLS: ReadonlySet<string> = new Set(["read", "grep", "find", "ls"]);
const READING_PROGRAMS: ReadonlySet<string> = new Set(
	"ack ag awk bat cat curl cut diff egrep fd fgrep find gh grep head jq less log ls more nl rg sed sqlite3 strings tail tree wc xxd zcat zgrep".split(" "),
);
const READING_GIT: ReadonlySet<string> = new Set("blame cat-file diff grep log ls-files ls-tree reflog shortlog show status".split(" "));
const READING_DEV3: ReadonlySet<string> = new Set(["conversations"]);
/** What may stand before the program itself: a loop's keyword, a wrapper, an assignment. */
const BEFORE_PROGRAM = /^(?:do|then|else|if|while|time|command|sudo|rtk|proxy|!|\{|[A-Za-z_]\w*=\S*)$/;

/** Whether a shell command looks things up. A pipe is judged by its first program: `bun test | tail` is a test run. */
export function readsOnly(command: string): boolean {
	return command.split(/&&|\|\||[;\n]/).some((statement) => {
		const words = statement.split("|")[0].replace(/[()]/g, " ").trim().split(/\s+/);
		const at = words.findIndex((word) => !BEFORE_PROGRAM.test(word));
		if (at < 0) return false;
		const program = words[at].split("/").pop() ?? "";
		const rest = words.slice(at + 1);
		if (program === "git") return READING_GIT.has(rest[rest[0] === "-C" ? 2 : 0]);
		return program === "dev3" ? READING_DEV3.has(rest[0]) : READING_PROGRAMS.has(program);
	});
}

interface Entry {
	type: string;
	customType?: string;
	data?: unknown;
	message?: CountedMessage & { stopReason?: string; toolCallId?: string };
}

interface Call {
	type?: string;
	id?: string;
	name?: string;
	arguments?: { command?: unknown };
}

/** What a call's stamp says of its turn and this hint; null for any other entry. */
type StampReader = (entry: Entry) => { turnAt: number; delegate?: string } | null;

export interface Digging {
	/** Tokens of this turn's search and read results, pictures left out. */
	tokens: number;
	/** A subagent was asked for in this turn. */
	delegated: boolean;
	/** The hint went out with a call that was answered; one that failed took its line with it. */
	hinted: boolean;
	/** The turn has a reply already: this is not its start. */
	answered: boolean;
}

/** `turnAt` names the turn, as its stamps do. */
export function diggingOf(branch: readonly Entry[], turnAt: number, stampOf: StampReader, model: CountModel): Digging {
	const digging: Digging = { tokens: 0, delegated: false, hinted: false, answered: false };
	const start = branch.findIndex((entry) => stampOf(entry)?.turnAt === turnAt);
	if (start < 0) return digging;
	const reading = new Set<string>();
	let hint = false;
	for (const entry of branch.slice(start)) {
		const stamp = stampOf(entry);
		if (stamp) hint = stamp.delegate !== undefined;
		const { message } = entry;
		if (entry.type !== "message" || !message) continue;
		if (message.role === "assistant") {
			if (message.stopReason !== "error") {
				digging.answered = true;
				digging.hinted ||= hint;
			}
			hint = false;
			for (const call of Array.isArray(message.content) ? (message.content as Call[]) : []) {
				if (call.type !== "toolCall") continue;
				if (call.name === SUBAGENT_TOOL) digging.delegated = true;
				const command = call.name === "bash" ? call.arguments?.command : undefined;
				if (READING_TOOLS.has(call.name ?? "") || (typeof command === "string" && readsOnly(command))) reading.add(call.id ?? "");
				else reading.delete(call.id ?? "");
			}
		} else if (message.role === "toolResult" && reading.has(message.toolCallId ?? "")) {
			digging.tokens += messageParts(message, model).results ?? 0;
		}
	}
	return digging;
}

export const delegationDue = ({ tokens, delegated, hinted }: Digging, chatTokens: number): boolean => tokens >= diggingThreshold(chatTokens) && !delegated && !hinted;

export const largeChatDue = ({ answered }: Digging, chatTokens: number): boolean => chatTokens >= LARGE_CHAT && !answered;

/** A turn dev3 starts to bring back a subagent's or a command's result: nobody asks for a new dig in it. */
export const bringsResult = (prompt: string): boolean => /^\[dev3\] (?:Subagent|Background command) \S+ ended\b/.test(prompt);

export const LARGE_CHAT_WORDS =
	"this chat is large and all of it is sent again with every call: searches, log digging and audits go to a subagent before you start, unless one command answers it";

export const delegationHint = (size: string): string =>
	`searches and reads put ~${size} tokens here this turn: if more digging is left and you need only its conclusion, hand the rest to a subagent`;
