/**
 * How dev3 counts what a request holds: one counter for the meter's projection and for `context_list`, so both speak of
 * the same tokens. No provider ships an exact local tokenizer for its current models, so text is counted by script and
 * shape, with weights fitted to two public tokenizers (decisions/2026/12/22/harness-context-projection-after-edits.md).
 * A count is an estimate: what the provider reports corrects it (`context-projection.ts`).
 */
import { base64ImageFacts } from "./image-size";

export interface CountModel {
	family: "gpt" | "claude";
	/** An image's patch side in pixels, the most patches it may cost, and tokens per patch. */
	image: { patch: number; most: number; perPatch: number };
	/** Whether thinking of earlier turns stays in the context; false: only that of the turn being worked on. */
	keepsReasoning: boolean;
	/** Whether the provider withholds thinking that follows an edit of earlier input (OpenAI, from GPT-6.2 on). */
	dropsReasoningAfterEdit: boolean;
}

const versionIn = (id: string, pattern: RegExp): number => {
	const match = pattern.exec(id);
	return match ? Number(match[1]) + Number(match[2] ?? 0) / 100 : Number.NaN;
};

/** What dev3 knows of how a model counts, from its id; an unknown one counts as the newest GPT without its edit rule. */
export function countModel(modelId: string | null | undefined): CountModel {
	const id = (modelId ?? "").toLowerCase();
	if (id.includes("claude")) {
		const version = versionIn(id, /claude-[a-z]+-(\d{1,2})(?:[-.](\d{1,2}))?(?!\d)/);
		return {
			family: "claude",
			image: { patch: 28, most: version < 4.07 ? 1_568 : 4_784, perPatch: 1 },
			keepsReasoning: !(version < (id.includes("opus") ? 4.05 : 4.06)),
			dropsReasoningAfterEdit: false,
		};
	}
	const version = versionIn(id, /gpt-(\d+)(?:\.(\d+))?/);
	return {
		family: "gpt",
		image: { patch: 32, most: version < 5.05 ? 2_500 : 10_000, perPatch: 1.2 },
		keepsReasoning: !(version < 5.06),
		dropsReasoningAfterEdit: version >= 6.02,
	};
}

/** Tokens per piece of text; `wide` is per character of a script written without spaces. */
interface Weights {
	word: number;
	longWordChar: number;
	digits: number;
	marks: number;
	extraMark: number;
	newline: number;
	indent: number;
	foreignWord: number;
	foreignChar: number;
	wide: number;
}

// Fitted by least squares to o200k_base and to Anthropic's published Claude tokenizer; `wide` is set by hand.
const WEIGHTS: Record<CountModel["family"], Weights> = {
	gpt: { word: 1.01, longWordChar: 0.14, digits: 1.19, marks: 0.77, extraMark: 0.06, newline: 0.48, indent: 1.44, foreignWord: 1, foreignChar: 0.15, wide: 0.9 },
	claude: { word: 0.98, longWordChar: 0.11, digits: 1.23, marks: 1.08, extraMark: 0.21, newline: 0.89, indent: 0.55, foreignWord: 2.75, foreignChar: 0.11, wide: 1.2 },
};

const isLower = (code: number) => code >= 97 && code <= 122;
const isUpper = (code: number) => code >= 65 && code <= 90;
const isDigit = (code: number) => code >= 48 && code <= 57;
const isSpace = (code: number) => code === 32 || code === 9;
const isBreak = (code: number) => code === 10 || code === 13;
const isMark = (code: number) => code > 32 && code < 128 && !isLower(code) && !isUpper(code) && !isDigit(code);
/** A letter outside ASCII of a script written with spaces (Cyrillic, Greek, accented Latin); CJK and emoji are wide. */
const isForeign = (code: number) => code >= 128 && code < 0x2e80;

/** Tokens in a text, one pass without allocating: about 4 ms per million characters. */
export function textTokens(text: string, family: CountModel["family"] = "gpt"): number {
	const w = WEIGHTS[family];
	const length = text.length;
	let sum = 0;
	let at = 0;
	while (at < length) {
		const code = text.charCodeAt(at);
		let end = at + 1;
		if (isLower(code) || isUpper(code)) {
			// A camelCase hump starts a new token, as `readFile` splits into two.
			for (; end < length; end++) {
				const next = text.charCodeAt(end);
				if (!isLower(next) && !(isUpper(next) && isUpper(text.charCodeAt(end - 1)))) break;
			}
			sum += w.word + w.longWordChar * Math.max(0, end - at - 6);
		} else if (isDigit(code)) {
			while (end < length && isDigit(text.charCodeAt(end))) end++;
			sum += w.digits * Math.ceil((end - at) / 3);
		} else if (isSpace(code)) {
			while (end < length && isSpace(text.charCodeAt(end))) end++;
			if (end - at > 1) sum += w.indent;
		} else if (isBreak(code)) {
			while (end < length && isBreak(text.charCodeAt(end))) end++;
			sum += w.newline;
		} else if (isMark(code)) {
			while (end < length && isMark(text.charCodeAt(end))) end++;
			sum += w.marks + w.extraMark * (end - at - 1);
		} else if (isForeign(code)) {
			while (end < length && isForeign(text.charCodeAt(end))) end++;
			sum += w.foreignWord + w.foreignChar * (end - at);
		} else if (code >= 0x2e80) sum += w.wide;
		at = end;
	}
	return Math.ceil(sum);
}

/** What an image whose size cannot be read counts as. */
const UNKNOWN_IMAGE_TOKENS = 1_500;

/** An image by its pixels, as both providers document it: patches, up to a most. Its base64 length says nothing. */
export function imageTokens(data: unknown, model: CountModel): number {
	const { width, height } = typeof data === "string" ? base64ImageFacts(data) : {};
	if (!width || !height) return UNKNOWN_IMAGE_TOKENS;
	const { patch, most, perPatch } = model.image;
	return Math.ceil(Math.min(Math.ceil(width / patch) * Math.ceil(height / patch), most) * perPatch);
}

/** What a request is made of. */
export type ContextKind = "system" | "tools" | "notes" | "meter" | "board" | "user" | "folded" | "summary" | "reply" | "reasoning" | "results" | "images";
export type KindTokens = Partial<Record<ContextKind, number>>;

export const sumOf = (parts: KindTokens): number => Object.values(parts).reduce((sum, tokens) => sum + tokens, 0);

export function addParts(into: KindTokens, from: KindTokens): void {
	for (const [kind, tokens] of Object.entries(from) as [ContextKind, number][]) into[kind] = (into[kind] ?? 0) + tokens;
}

export const scaled = (parts: KindTokens, scale: number): KindTokens =>
	scale === 1 ? parts : (Object.fromEntries(Object.entries(parts).map(([kind, tokens]) => [kind, Math.round(tokens * scale)])) as KindTokens);

interface Block {
	type?: string;
	text?: unknown;
	thinking?: unknown;
	thinkingSignature?: unknown;
	name?: unknown;
	arguments?: unknown;
	data?: unknown;
}

interface ToolLike {
	name?: string;
	description?: unknown;
	parameters?: unknown;
}

/** The fields of pi's agent messages a count reads. */
export interface CountedMessage {
	role: string;
	timestamp?: number;
	content?: unknown;
	summary?: unknown;
	customType?: string;
	provider?: string;
	model?: string;
	usage?: { reasoning?: unknown };
	sections?: Record<string, string | null>;
	toolsAdded?: readonly ToolLike[];
	toolsRemoved?: readonly ToolLike[];
	diagnostics?: readonly { type?: string; details?: { transformations?: readonly { id?: unknown }[] } }[];
}

/** A message across a request, the session's branch and a line's place in either: pi keeps both fields on every copy. */
export const messageKey = (message: { role: string; timestamp?: number }) => `${message.role}:${message.timestamp ?? ""}`;

const blocksOf = (content: unknown): Block[] =>
	typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content as Block[]).filter((block) => block && typeof block === "object") : [];

/** A rough token count of message content, the one the tools and the Session usage both report. */
export function tokensOf(content: unknown, model: CountModel = countModel(null)): number {
	let sum = 0;
	for (const block of blocksOf(content)) {
		if (typeof block.text === "string") sum += textTokens(block.text, model.family);
		else if (typeof block.thinking === "string") sum += textTokens(block.thinking, model.family);
		else if (block.type === "toolCall") sum += textTokens(String(block.name ?? "") + JSON.stringify(block.arguments ?? {}), model.family);
		else if (block.type === "image") sum += imageTokens(block.data, model);
	}
	return Math.max(1, sum);
}

/** What a message's role and framing cost beside its text. */
const MESSAGE_FRAME = 4;
const BOARD_OPEN = "<dev3-board";
const BOARD_CLOSE = "</dev3-board>";
export const FOLDED_TOPIC_START = "[Topic folded by the agent";

function boardTokens(text: string, family: CountModel["family"]): number {
	let sum = 0;
	for (let start = text.indexOf(BOARD_OPEN); start >= 0; ) {
		const end = text.indexOf(BOARD_CLOSE, start);
		if (end < 0) break;
		sum += textTokens(text.slice(start, end + BOARD_CLOSE.length), family);
		start = text.indexOf(BOARD_OPEN, end);
	}
	return sum;
}

/** The thinking a reply carries: what the provider says it cost, hidden part included, else its visible text. */
function reasoningTokens(message: CountedMessage, model: CountModel): number {
	const thinking = blocksOf(message.content).filter((block) => block.type === "thinking");
	if (thinking.length === 0) return 0;
	const reported = message.usage?.reasoning;
	if (typeof reported === "number" && reported > 0) return reported;
	return thinking.reduce((sum, block) => sum + textTokens(String(block.thinking ?? ""), model.family), 0);
}

interface CountedOnce {
	content: unknown;
	parts: Readonly<KindTokens>;
}

/** Counts by model kind and message: a session's messages are asked about on every call, and never change once stored. */
const counted = new Map<string, WeakMap<object, CountedOnce>>();
const toolCounts = new Map<string, WeakMap<object, number>>();

function countsOf<Value>(all: Map<string, WeakMap<object, Value>>, kind: string): WeakMap<object, Value> {
	let counts = all.get(kind);
	if (!counts) all.set(kind, (counts = new WeakMap()));
	return counts;
}

/** One message's tokens by kind. Tool schemas are counted per request ({@link countRequest}): a later message may replace them. */
export function messageParts(message: CountedMessage, model: CountModel): Readonly<KindTokens> {
	const counts = countsOf(counted, `${model.family}:${model.image.patch}:${model.image.most}:${model.image.perPatch}`);
	const content = message.content ?? message.summary;
	const known = counts.get(message);
	if (known && known.content === content) return known.parts;
	const parts = partsOf(message, model);
	counts.set(message, { content, parts });
	return parts;
}

function toolTokens(tool: ToolLike, { family }: CountModel): number {
	const counts = countsOf(toolCounts, family);
	let tokens = counts.get(tool);
	if (tokens === undefined) {
		const { name, description, parameters } = tool;
		counts.set(tool, (tokens = textTokens(JSON.stringify({ name, description, parameters }), family) + MESSAGE_FRAME));
	}
	return tokens;
}

function partsOf(message: CountedMessage, model: CountModel): KindTokens {
	const { family } = model;
	const blocks = blocksOf(message.content ?? message.summary);
	const text = blocks.reduce((sum, block) => sum + (typeof block.text === "string" ? textTokens(block.text, family) : 0), 0) + MESSAGE_FRAME;
	const images = blocks.reduce((sum, block) => sum + (block.type === "image" ? imageTokens(block.data, model) : 0), 0);
	const withImages = (parts: KindTokens): KindTokens => (images > 0 ? { ...parts, images } : parts);
	switch (message.role) {
		case "system":
			return { system: text + Object.values(message.sections ?? {}).reduce((sum, section) => sum + (section ? textTokens(section, family) : 0), 0) };
		case "assistant": {
			const calls = blocks.reduce((sum, block) => sum + (block.type === "toolCall" ? textTokens(`${String(block.name ?? "")}${JSON.stringify(block.arguments ?? {})}`, family) + MESSAGE_FRAME : 0), 0);
			const reasoning = reasoningTokens(message, model);
			return withImages({ reply: text + calls, ...(reasoning > 0 ? { reasoning } : {}) });
		}
		case "toolResult":
			return withImages({ results: text });
		case "user": {
			const board = blocks.reduce((sum, block) => sum + (typeof block.text === "string" ? boardTokens(block.text, family) : 0), 0);
			const first = blocks.find((block) => typeof block.text === "string")?.text as string | undefined;
			return withImages({ [first?.startsWith(FOLDED_TOPIC_START) ? "folded" : "user"]: Math.max(0, text - board), ...(board > 0 ? { board } : {}) });
		}
		case "compactionSummary":
		case "branchSummary":
			return { summary: text };
		default:
			return withImages({ [message.customType === "dev3-meter" ? "meter" : "notes"]: text });
	}
}

/** Ids of the thinking the provider said it withheld from the newest reply: it says so again on every request. */
function withheldIds(messages: readonly CountedMessage[]): Set<string> {
	const newest = [...messages].reverse().find((message) => message.role === "assistant");
	return new Set((newest?.diagnostics ?? []).flatMap((each) => (each.type === "openai_input_transformations" ? (each.details?.transformations ?? []).map(({ id }) => String(id)) : [])));
}

const isWithheld = (message: CountedMessage, ids: ReadonlySet<string>) =>
	ids.size > 0 && blocksOf(message.content).some((block) => typeof block.thinkingSignature === "string" && [...block.thinkingSignature.slice(0, 200).matchAll(/"id":"([^"]+)"/g)].some((match) => ids.has(match[1])));

export interface RequestCount {
	kinds: KindTokens;
	total: number;
	/** Thinking left out only because an edit not yet answered precedes it: the provider may still count it. */
	unsureReasoning: number;
}

/**
 * A whole outgoing request by kind: the system text, the tool schemas in force, and every message, the meter's own lines
 * included. `editedFrom`: the index an edit the provider has not seen yet changed the request at. `scaleOf`: what a
 * message costs per token counted here, where the provider's readings tell.
 */
export function countRequest(messages: readonly CountedMessage[], model: CountModel, editedFrom = Number.POSITIVE_INFINITY, scaleOf: (message: CountedMessage) => number = () => 1): RequestCount {
	const kinds: KindTokens = {};
	const tools = new Map<string, number>();
	const withheld = withheldIds(messages);
	const turnStart = model.keepsReasoning ? -1 : messages.map((message) => message.role).lastIndexOf("user");
	let unsureReasoning = 0;
	messages.forEach((message, index) => {
		const parts = { ...scaled(messageParts(message, model), scaleOf(message)) };
		if (parts.reasoning && (index < turnStart || isWithheld(message, withheld))) delete parts.reasoning;
		else if (parts.reasoning && model.dropsReasoningAfterEdit && index >= editedFrom) {
			unsureReasoning += parts.reasoning;
			delete parts.reasoning;
		}
		addParts(kinds, parts);
		for (const tool of message.toolsRemoved ?? []) tools.delete(String(tool.name));
		for (const tool of message.toolsAdded ?? []) tools.set(String(tool.name), toolTokens(tool, model));
	});
	if (tools.size > 0) kinds.tools = [...tools.values()].reduce((sum, tokens) => sum + tokens, 0);
	return { kinds, total: sumOf(kinds), unsureReasoning };
}
