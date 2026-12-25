/** What the load bench plays: how many chats, how long their histories are, what every turn asks for. Pure and seeded. */

export const CHAT_KINDS = ["short", "medium", "long"] as const;
export type ChatKind = (typeof CHAT_KINDS)[number];
/** Seeded session size in MB. `long` is the brief's "over 20 MB". */
export const HISTORY_MB: Record<ChatKind, number> = { short: 0.2, medium: 2, long: 22 };

export interface Workload {
	chats: number;
	turns: number;
	/** Model calls that answer with tools, per turn; one more call ends it. */
	steps: number;
	/** Chats started per second, so one ramp has the same pace at every size. */
	startRate: number;
	/** Share of chats with a long and with a medium history; the rest are short. */
	longShare: number;
	mediumShare: number;
	/** Every n-th chat starts two subagents in each turn; 0 for none. */
	subagentEvery: number;
	/** The fake model: wait before the first token, then `chunks` pieces `chunkMs` apart. */
	firstTokenMs: number;
	chunks: number;
	chunkMs: number;
	toolMs: number;
	/** Size of the seeded tasks.json. */
	boardMb: number;
	accounts: number;
	/** Every n-th turn of a chat without subagents ends in a refusal by the model, which must reach the user; 0 for none. */
	failEvery: number;
}

export const DEFAULT_WORKLOAD: Omit<Workload, "chats"> = {
	turns: 3, steps: 4, startRate: 10, longShare: 0.04, mediumShare: 0.36, subagentEvery: 10,
	firstTokenMs: 1_000, chunks: 40, chunkMs: 75, toolMs: 600, boardMb: 31, accounts: 1, failEvery: 0,
};

export interface ChatPlan {
	index: number;
	kind: ChatKind;
	taskId: string;
	startMs: number;
	subagents: number;
	account: number;
	/** A history of its own instead of its kind's (`soak.ts`). */
	history?: HistoryShape;
}

export interface HistoryShape {
	mb: number;
	/** The part of it before the last compaction. After that only edits take text out, as in a chat dev3 cleans by itself. */
	compactedShare: number;
}

export const historyMb = (chat: Pick<ChatPlan, "kind" | "history">): number => chat.history?.mb ?? HISTORY_MB[chat.kind];

/** A number in [0, 1) that depends only on its arguments. */
export function seeded(...parts: number[]): number {
	let hash = 0x811c9dc5;
	for (const part of parts) hash = Math.imul(hash ^ (part + 0x9e37), 0x01000193);
	hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
	return ((hash ^ (hash >>> 12)) >>> 0) / 4_294_967_296;
}

/** Spreads each kind evenly over the ramp, so every size meets long chats at the same pace. At least one of each kind asked for. */
export function planChats(load: Workload): ChatPlan[] {
	const long = load.longShare > 0 ? Math.max(1, Math.round(load.chats * load.longShare)) : 0;
	const medium = load.mediumShare > 0 ? Math.max(1, Math.round(load.chats * load.mediumShare)) : 0;
	const kinds: ChatKind[] = Array.from({ length: load.chats }, () => "short");
	const place = (kind: ChatKind, count: number) => {
		for (let n = 0; n < count; n++) {
			let at = Math.floor(((n + 0.5) * load.chats) / count);
			for (let tried = 0; kinds[at] !== "short" && tried < load.chats; tried++) at = (at + 1) % load.chats;
			kinds[at] = kind;
		}
	};
	place("long", long);
	place("medium", medium);
	return kinds.map((kind, index) => ({
		index, kind,
		taskId: `${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`,
		startMs: Math.round((index * 1000) / load.startRate),
		subagents: load.subagentEvery && index % load.subagentEvery === load.subagentEvery - 1 ? 2 : 0,
		account: index % load.accounts,
	}));
}

export function turnFails(load: Workload, chat: number, turn: number): boolean {
	const subagents = load.subagentEvery > 0 && chat % load.subagentEvery === load.subagentEvery - 1;
	return load.failEvery > 0 && !subagents && (chat * load.turns + turn) % load.failEvery === 0;
}

/** Names one turn inside the request the model gets: `P` a chat's own turn, `C` a subagent's. */
export interface TurnMark {
	id: string;
	child: boolean;
	chat: number;
	turn: number;
	steps: number;
	subagents: number;
}

export function markText(mark: Omit<TurnMark, "id" | "child"> & { childIndex?: number }): string {
	const who = mark.childIndex === undefined ? `P${mark.chat}.${mark.turn}` : `C${mark.chat}.${mark.turn}.${mark.childIndex}`;
	return `[[${who} steps=${mark.steps} subagents=${mark.subagents}]]`;
}

const MARK = /\[\[([PC])(\d+)\.(\d+)(?:\.\d+)? steps=(\d+) subagents=(\d+)\]\]/;

/** What a finished turn says, so a stored session proves its answer arrived. */
export const answerText = (id: string) => `Finished <<${id}>>.`;

export interface RequestState {
	mark: TurnMark;
	/** Tool batches the turn has already run. */
	step: number;
	/** When the last batch's own tools began and ended, by their own clock. */
	tools: { start: number; end: number } | null;
}

/**
 * Reads the turn out of a raw request body without parsing it: at 1000 chats the fake model must stay cheap. A chat's own
 * mark wins over the subagent marks its tool calls carry.
 */
export function readRequest(body: string): RequestState | null {
	let at = body.lastIndexOf("[[P");
	if (at < 0) at = body.lastIndexOf("[[C");
	const found = at < 0 ? null : MARK.exec(body.slice(at, at + 80));
	if (!found) return null;
	const [text, who, chat, turn, steps, subagents] = found;
	const tail = body.slice(at);
	const batches = tail.split('"tool_calls":[').slice(1);
	const stamps = [...(batches[batches.length - 1] ?? "").matchAll(/@@(\d+),(\d+)@@/g)];
	return {
		mark: { id: text.slice(2, text.indexOf(" ")), child: who === "C", chat: Number(chat), turn: Number(turn), steps: Number(steps), subagents: Number(subagents) },
		step: batches.length,
		tools: stamps.length ? { start: Math.min(...stamps.map((each) => Number(each[1]))), end: Math.max(...stamps.map((each) => Number(each[2]))) } : null,
	};
}

/** The bench's tool: stamps its own start and end, so our time and the tool's never mix. */
export const TOOL_SCRIPT = `use Time::HiRes qw(time sleep);
my ($ms, $bytes) = @ARGV; my $start = int(time * 1000);
sleep($ms / 1000);
my $line = "a line of synthetic command output with a path src/feature/module.ts and a number 12345\\n";
print $line x int($bytes / length $line); printf "@@%d,%d@@\\n", $start, int(time * 1000);
`;

/** What dev3 logs when a card move fails: for good, or until it tries again. */
export const LOST_MOVE = /Could not move a harness task's card/;
/** What the file lock logs when a holder took too long or a wait ran out. */
export const LOCK_TROUBLE = /Breaking stale lock|Lock already released|Lock acquisition timed out/;
export const LATE_MOVE = /A card('s status is late| cannot be read): trying again/;
