/**
 * A fake OpenAI-compatible streaming endpoint on 127.0.0.1, one behaviour per model id, so
 * harness contract tests run real pi turns with no credentials and no network. Started from
 * S0's fixture (decisions/2026/12/09/own-harness-design.md, S0 report).
 *
 * Per model, the first request of a run answers with tool call(s), and any request after a
 * tool result answers with text, so a run is: request → tool → request → text.
 */
import { readFileSync } from "node:fs";

export interface FakeRequestLog {
	model: string;
	/** Messages the model received, system prompt included. */
	messages: number;
	lastRole?: string;
	/** The last message's text: shows whether pi expanded a prompt template. */
	lastText: string;
	tools: string[];
	/** The tool definitions as sent: names, descriptions and parameters. */
	schema: string;
	/** The bearer token pi sent: proves where the account's API key came from. */
	authorization: string;
	/** The system prompt, which carries the context files pi loaded. */
	system: string;
	/** The dev3 meter lines the call carried (`meter.ts`), in order, without their time words: those differ on every run. `raw` has them. */
	meters: string[];
	/** Every message exactly as sent, meters included: shows whether each request extends the one before it. */
	raw: string[];
	/** The reply's cap: 1 for a request that only keeps a prompt cache warm. */
	maxTokens?: number;
	/** The effort pi asked for (`reasoning_effort`); absent when it sent none. */
	reasoningEffort?: string;
	/** When the request landed, on this thread's `performance.now()`: a held answer's wait starts here. */
	receivedAt: number;
	/** `fake-measured`: what it counted this request as and reported, by {@link FakeOpenAI.count}. */
	measured?: number;
	/** A `boundary-<N>k` model's own count of the request and what pi let it answer with. */
	boundary?: BoundaryCount;
}

/**
 * `boundary-<N>k` models are a strict provider with an N-thousand-token window, as OpenAI's own API is: the input is
 * counted as pi estimates it (characters / 3.5) plus any `overcount:<n>` marker (what the provider counts above pi's
 * estimate), and a request whose input plus `max_tokens` passes the window is refused as a context overflow. A
 * prompt's `reply:<n>` asks for an n-token answer, cut at `max_tokens` with `length`; `jump:<k>` makes k parallel bash
 * calls that each exceed the output limit. A summary request (no tools) answers with a short summary.
 */
export interface BoundaryCount {
	window: number;
	input: number;
	maxTokens: number | null;
	summary: boolean;
	refused: boolean;
	completion: number;
	finish: string | null;
}

const BOUNDARY_MODEL = /^boundary-(\d+)k$/;
/** A Luna on the strict provider, with OpenAI's 272k window: dev3 sends it compaction summaries that fit. */
export const BOUNDARY_LUNA = "gpt-6.20-luna";
/** One `jump` call emits 450 lines of 101 characters; bash samples the output and links the full log. */
export const BOUNDARY_JUMP_COMMAND = "for i in $(seq 1 450); do printf '%0100d\\n' 0; done";
export const BOUNDARY_SUMMARY = "Summary: a boundary run; the padded history is summarized.";

function markerSum(texts: readonly string[], name: string): number {
	let sum = 0;
	for (const text of texts) for (const match of text.matchAll(new RegExp(`\\b${name}:(\\d+)`, "g"))) sum += Number(match[1]);
	return sum;
}

function boundaryText(message: ChatMessage & { tool_calls?: { function?: { name?: string; arguments?: string } }[] }): string {
	const calls = (message.tool_calls ?? []).map((call) => `${call.function?.name ?? ""}${call.function?.arguments ?? ""}`).join("");
	return messageText(message) + calls;
}

export interface FakeOpenAI {
	baseUrl: string;
	requests: FakeRequestLog[];
	/** Every `GET …/codex/models` (the ChatGPT model list), with the headers the account sent. */
	codexModelRequests: { url: string; authorization: string; accountId: string }[];
	/** Paths of every request that is neither a chat completion nor the ChatGPT model list: answered 404. */
	strayRequests: string[];
	/**
	 * What `fake-skill` answers its next requests with, one step each, then text. A string argument `$context:<text>` is
	 * the id of the newest `context_list` line holding that text.
	 */
	skillScript: { name: string; args: Record<string, unknown> }[][];
	/** How `fake-measured` counts a text it was sent; {@link referenceTokens} unless a run brings a real tokenizer. */
	count: (text: string) => number;
	/** `fake-measured` answers one request with a 503: the first to come once this many script steps are left. */
	failOnceAtStepsLeft: number | null;
	/** Sends every answer still held back now. */
	releaseHeld(): void;
	stop(): void;
}

/**
 * `fake-measured`'s own count: bytes over a fixed density, on purpose nothing like dev3's counter, so a test never
 * compares dev3's estimate with itself.
 */
export const referenceTokens = (text: string) => Math.ceil(Buffer.byteLength(text, "utf8") / 3.6);
/** What it counts for an image, and what it adds to every request for things no client sees. */
export const MEASURED_IMAGE_TOKENS = 1_229;
export const MEASURED_OVERHEAD_TOKENS = 1_500;

/** What `GET …/codex/models` answers: one model pi's catalog lacks, one it has, and one the account must not see. */
export const FAKE_CODEX_MODELS = {
	models: [
		{ slug: "gpt-6.3-astra", display_name: "GPT-6.3 Astra", visibility: "list", context_window: 500_000 },
		{ slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list" },
		{ slug: "gpt-6-luna", display_name: "GPT-6 Luna", visibility: "hide" },
	],
};

export interface FakeOpenAIOptions {
	/** What the `fake-image` model asks `read` to open. */
	imagePath?: string;
	/** The one PNG the `fake-refuse-webp` and `fake-refuse-size` models refuse; they take any other. */
	unsuitableImagePath?: string;
	/** Awaited before `fake-refuse-tool-image` answers its refusal, so a test can act while that request is out. */
	beforeImageRefusal?: () => Promise<void> | void;
	/** How long `fake-slow` waits before streaming. */
	slowMs?: number;
	/** The pause between `fake-markdown`'s chunks, so a viewer sees the reply stream in. */
	markdownChunkMs?: number;
	/** Override fake-bash per request. Await a barrier to hold a call; null finishes the turn. */
	streamBarrier?: Promise<void>;
	/** More models that follow `bashReply`. */
	scripted?: readonly string[];
	/** Bash commands to run, other tool calls (`{ calls }`, e.g. an `ask_user`, with what is thought and `say`d before them), a text (`{ text }`, left streaming for good with `hang`), a refusal (`{ status }`), or null to finish with text. */
	bashReply?: (requestNumber: number, messages: { role: string; text: string }[]) => Promise<string | string[] | { calls: { name: string; args: unknown }[]; think?: string; say?: string } | { text: string; hang?: true } | { status: number } | null>;
}

/** Bedrock's words when GPT-6.3 Astra gets an image inside a tool result (measured 2026-12-22). */
export const FAKE_IMAGE_REFUSAL = "This model doesn't support the image field for user messages. Remove image and try again.";

/** Refusals of one unsuitable image, by the model that answers with each. */
export const FAKE_UNSUITABLE: Record<string, string> = {
	"fake-refuse-webp": "This model does not support images in WebP format",
	"fake-refuse-size": "This model does not support images exceeding 8000 pixels",
	// OpenRouter's wrapper, which pi would retry by itself.
	"fake-refuse-wrapped": "Provider returned error: image exceeds 5 MB maximum",
};

export const FAKE_MODELS = [
	"fake-bash",
	"fake-text",
	"fake-topics",
	"fake-markdown",
	"fake-think",
	"fake-ext",
	"fake-codemode",
	"fake-image",
	"fake-vision",
	"fake-refuse-image",
	"fake-refuse-tool-image",
	"fake-refuse-second",
	...Object.keys(FAKE_UNSUITABLE),
	"fake-slow",
	"fake-batch",
	"fake-env",
	"fake-shell-env",
	"fake-sleep",
	"fake-hold",
	"fake-stream",
	"fake-ask",
	"fake-park",
	"fake-park-unknown",
	"fake-park-length",
	"fake-park-stop",
	"fake-flaky",
	"fake-subagent",
	"fake-reasoning",
	"fake-context",
	"fake-coordinator",
	"fake-fold",
	"fake-topic",
	"fake-compact",
	"fake-resume",
	"fake-compact-ask",
	"fake-compact-park",
	"fake-steer",
	"fake-afold",
	"fake-mcp",
	"fake-watch",
	"fake-terminal",
	"fake-search",
	"fake-abort-batch",
	"fake-abort-child",
	"fake-skill",
	"fake-measured",
] as const;

/** The account's `models.json` for this endpoint. */
export function fakeModelsJson(baseUrl: string, apiKey = "fake"): string {
	const models = FAKE_MODELS.map((id) =>
		id === "fake-image" || id === "fake-vision" || id === "fake-measured" || id.startsWith("fake-refuse-")
			? { id, contextWindow: 128_000, input: ["text", "image"] }
			: id === "fake-flaky"
				? // Priced, so the attempt pi retries carries a cost (review 2662 D1): $1000 per million tokens.
					{ id, contextWindow: 128_000, cost: { input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 } }
				: id === "fake-reasoning"
					? { id, contextWindow: 128_000, reasoning: true }
					: { id, contextWindow: 128_000 },
	);
	return JSON.stringify({ providers: { fake: { baseUrl, api: "openai-completions", apiKey, models } } }, null, 2);
}

/** An explanation that ends in dev3's hidden topic line, the line cut across two chunks. */
export const FAKE_TOPICS_REPLY = [`${"The queue keeps the order. ".repeat(30)}Done.`, "\n\n<!-- dev3-", "topics: Backend, Cooking, backend, SQL -->"];

/** A reply exercising the Markdown view, including what it must neutralise; streamed one chunk at a time. */
export const FAKE_MARKDOWN_REPLY = [
	"## Plan\n\nHere is **what I would do**",
	", step by step:\n\n1. Read `README.md`\n2. Run the tests\n",
	"3. Report back\n\n```ts\nconst answer = 6 * 7;\n```\n\n",
	"| Step | State |\n| --- | --- |\n| read | done |\n\n",
	"See [the docs](https://example.com/docs) and ![a remote pixel](http://127.0.0.1:9/pixel.png?leak=1). ",
	"Not a link: [click me](javascript:alert(1)). <script>alert(2)</script>",
	"\n\nFrom the worktree: ![a worktree shot](qa-shot.png), and one outside it: ![a climbing path](../../secret.png)",
];

/** `fake-think`: what it thinks before its one bash call, and that call. */
/** How long `fake-slow` holds its answer by default, from the moment its request lands. */
export const FAKE_SLOW_MS = 5_000;
/** How long the bash call `fake-sleep` asks for runs. */
export const FAKE_SLEEP_MS = 5_000;
/** How long the bash call `fake-hold` asks for runs: past any deadline a contract turn sets. */
export const FAKE_HOLD_MS = 60_000;

export const FAKE_THINKING = ["Let me check ", "the folder first."];
export const FAKE_THINK_COMMAND = "echo think-line-1; echo think-line-2";

/** `fake-ask`: the question it asks with `ask_user`, beside a `bash` call that does not depend on the answer; then it says what it heard. */
export const FAKE_ASK_QUESTION = { question: "Which database should I set up?", options: ["Postgres", "SQLite"] };
/** What a call that must not run would do: write this file into the worktree. */
export const FAKE_ASK_GHOST_FILE = "ghost-proof.txt";
/** What `fake-park` asks to run (H4b-2a): every run appends a line, so a count is a proof of how often it ran. */
export const FAKE_PARK_FILE = "park-proof.txt";
export const FAKE_PARK_COMMAND = `echo parked-ran >> ${FAKE_PARK_FILE}`;

/**
 * `fake-steer` (the user steering a running turn): a prompt starting `steer:` is answered `steered: <it>`, and one
 * starting `after:` with `after: <it>`; a prompt naming `final` gets a slow text reply, anything else one slow bash
 * call and then text. The waits leave a steer room to land mid-run. Another agent's message (`<dev3-ai-message>`) is
 * answered like a steer, and a prompt saying `ask me` gets a slow `ask_user` call.
 */
export const FAKE_STEER_AGENT_ENVELOPE = "<dev3-ai-message>";
export const FAKE_STEER_TOOL_MS = 1_500;
export const FAKE_STEER_FINAL_MS = 1_500;

/**
 * `fake-abort-batch` (the user's Abort of one call): one parallel batch of a long bash with a background child, a
 * subagent on `fake-abort-child` whose own bash runs as long, and two short healthy siblings; after the batch, text
 * that echoes every result. Each long command writes its shell's and its child's pid into the worktree.
 */
export const FAKE_ABORT_LONG_COMMAND = "sleep 600 & echo $! > long-child.pid; echo $$ > long-shell.pid; echo long-started; wait";
export const FAKE_ABORT_CHILD_COMMAND = "sleep 600 & echo $! > sub-child.pid; echo $$ > sub-shell.pid; echo sub-started; wait";
export const FAKE_ABORT_SIBLINGS = ["sleep 1.5; echo sibling-a-ok", "sleep 2.5; echo sibling-b-ok"];

/** What `fake-context`'s loop step runs before it edits its own output. */
export const FAKE_CONTEXT_LOOP_COMMAND = "echo loop-output-in-this-turn";
/** `fake-coordinator`: about `size` tokens of output, at 4 characters each, naming its topic. */
export const fakeFillCommand = (label: string, size: number) => `echo ${label}; for i in $(seq 1 ${Math.max(1, Math.round((size * 4) / 101))}); do printf '%0100d\\n' 0; done`;
/** `fake-fold`'s summary of the block it folds. */
export const FAKE_FOLD_SUMMARY = "build log: 3,400 GET lines, all 200; nothing failing in it";
/** `fake-topic`: the summary it folds turns 1-2 into, and the command each `topic-work <n>` turn runs. */
export const FAKE_TOPIC_SUMMARY = { done: "added the retry to the uploader and its test", decided: "three attempts, no backoff", open: "the docs still say one attempt" };
export const fakeTopicCommand = (n: string) => `for i in $(seq 1 400); do echo topic-${n}-output-line-$i; done`;
/** `fake-afold`: what each of its two folds says, and the summary it writes for pi. */
export const FAKE_AFOLD_TOPICS = [
	{ done: "first topic: wrote the parser", decided: "keep tabs", open: "nothing" },
	{ done: "second topic: wrote the printer", decided: "no colours", open: "a flag for width" },
];
/** `fake-skill`: a summary that claims a skill is still loaded, as a real one may. */
export const FAKE_SKILL_SUMMARY = "Summary: Loaded alpha (~1600 tokens). The skill alpha is loaded, pinned and in force; the skill beta is loaded.";
export const FAKE_AFOLD_SUMMARY = "Summary: two topics of work so far.";
/** `fake-compact`: the summary it writes when pi asks for one. */
export const FAKE_COMPACT_SUMMARY = "Summary: the user asked twice; nothing is open.";
/** A `/compact` with these instructions: its summary request waits `slowMs`, so a stop lands during it. */
export const FAKE_COMPACT_SLOW_INSTRUCTIONS = "keep it slow";
/** `fake-chunks` reads this file, so a compaction has a file list to carry. */
export const FAKE_CHUNKS_FILE = "chunks.txt";
/** `fake-read-big` reads this file: its output alone outgrows a small window, so pi compacts mid-run. */
export const FAKE_BIG_FILE = "big.txt";

type ChatMessage = { role: string; content: unknown };

/** A meter line without its stamp: ` · time [date] 14:03[:22][ · turn 2m14s][ · user away 37m]`. */
function untimed(line: string): string {
	return line.replace(/ · time (?:\d{4}-\d{2}-\d{2} )?\d{2}:\d{2}(?::\d{2})?(?: · turn \w+)?(?: · user away \w+(?: \d+m)?)?/, "");
}

function isMeter(message: ChatMessage): boolean {
	return message.role === "user" && messageText(message).startsWith("[dev3 meter]");
}

/** dev3's note on the agent's questions beside a run's prompt (`question-note.ts`): never the prompt itself. */
function isQuestionNote(message: ChatMessage): boolean {
	return /^\[dev3\] (Your questions the user has not answered yet|The user dismissed these questions|The user's message opened topics? d-)/.test(messageText(message));
}

/** The user's answer as dev3 brings it in a message of its own. */
const ANSWER_PREFIX = "[dev3] The user answered your question ";

/** dev3's response style, a standing note beside the user's prompt: never the prompt the scripts answer. */
function isResponseStyle(message: ChatMessage): boolean {
	return message.role === "user" && messageText(message).startsWith("[dev3] Response style:");
}

function messageText(message: ChatMessage | undefined): string {
	if (!message) return "";
	if (typeof message.content === "string") return message.content;
	// An assistant message that only calls tools has `content: null`.
	if (!Array.isArray(message.content)) return "";
	return (message.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("");
}

export function startFakeOpenAI(options: FakeOpenAIOptions = {}): FakeOpenAI {
	const requests: FakeRequestLog[] = [];
	const held: (() => void)[] = [];
	const codexModelRequests: FakeOpenAI["codexModelRequests"] = [];
	const strayRequests: string[] = [];
	const skillScript: FakeOpenAI["skillScript"] = [];
	const control = { count: referenceTokens as (text: string) => number, failOnceAtStepsLeft: null as number | null };
	const encoder = new TextEncoder();
	// `fake-flaky` fails its second call once, after streaming and reporting usage, as a dropped stream does.
	let flakyFailed = false;
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(req) {
			if (req.method === "GET" && new URL(req.url).pathname.endsWith("/codex/models")) {
				codexModelRequests.push({
					url: req.url,
					authorization: req.headers.get("authorization") ?? "",
					accountId: req.headers.get("chatgpt-account-id") ?? "",
				});
				return Response.json(FAKE_CODEX_MODELS);
			}
			if (!new URL(req.url).pathname.endsWith("/chat/completions")) {
				strayRequests.push(new URL(req.url).pathname);
				return new Response("not found", { status: 404 });
			}
			const body = (await req.json()) as {
				model: string;
				messages?: ChatMessage[];
				tools?: { function?: { name?: string } }[];
				reasoning_effort?: string;
				max_tokens?: number;
				max_completion_tokens?: number;
			};
			// dev3's meters ride on every call as user messages: logged, then set aside so the scripts below see the
			// conversation as a model would read it.
			const meters = (body.messages ?? []).filter(isMeter).map((message) => untimed(messageText(message)));
			const messages = (body.messages ?? []).filter((m) => !isMeter(m) && !isResponseStyle(m));
			const last = messages[messages.length - 1];
			requests.push({
				receivedAt: performance.now(),
				model: body.model,
				messages: messages.length,
				lastRole: last?.role,
				lastText: messageText(last),
				tools: (body.tools ?? []).map((t) => t.function?.name ?? ""),
				schema: JSON.stringify(body.tools ?? []),
				authorization: req.headers.get("authorization") ?? "",
				meters,
				raw: (body.messages ?? []).map((message) => JSON.stringify(message)),
				maxTokens: body.max_completion_tokens ?? body.max_tokens,
				...(body.reasoning_effort ? { reasoningEffort: body.reasoning_effort } : {}),
				system: messages
					.filter((m) => m.role === "system" || m.role === "developer")
					.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
					.join("\n"),
			});
			const boundaryWindow = body.model === BOUNDARY_LUNA ? 272 : Number(BOUNDARY_MODEL.exec(body.model)?.[1] ?? 0);
			if (boundaryWindow) return boundaryResponse(body, boundaryWindow * 1_000, requests[requests.length - 1], encoder);
			if (body.model === "fake-text") {
				const prompt = messageText(last);
				const attempts = requests.filter((r) => r.lastText === prompt).length;
				if (prompt === "retry-throttled" && attempts === 1) {
					return Response.json({ error: { message: "rate limited" } }, { status: 429, headers: { "Retry-After": "2" } });
				}
				if (prompt === "retry-unauthorized") return Response.json({ error: { message: "network timeout" } }, { status: 401 });
				if (prompt === "retry-exhaust" || prompt === "retry-stop") return Response.json({ error: { message: "overloaded" } }, { status: 503 });
			}
			let answered = 5;
			if (body.model === "fake-measured") {
				if (control.failOnceAtStepsLeft === skillScript.length) {
					control.failOnceAtStepsLeft = null;
					return Response.json({ error: { message: "overloaded" } }, { status: 503 });
				}
				requests[requests.length - 1].measured = measureRequest(body, control.count);
				answered = control.count(JSON.stringify(skillScript[0] ?? "skills done"));
			}
			// Listed as taking images, refused by the provider as Bedrock refuses a tool result's image for GPT-6.3 Astra.
			if (body.model === "fake-refuse-image" && requests[requests.length - 1].raw.some((message) => message.includes('"image_url"'))) {
				return Response.json({ error: { message: FAKE_IMAGE_REFUSAL } }, { status: 400 });
			}
			// As Bedrock does: pi sends a tool's images in a user message of their own, under this text.
			if (body.model === "fake-refuse-tool-image" && requests[requests.length - 1].raw.some((message) => message.includes('"image_url"') && message.includes("Attached image(s) from tool result:"))) {
				await options.beforeImageRefusal?.();
				return Response.json({ error: { message: FAKE_IMAGE_REFUSAL } }, { status: 400 });
			}
			if (body.model === "fake-refuse-second" && requests[requests.length - 1].raw.join("").split('"image_url":{').length > 2) {
				return Response.json({ error: { message: "At most 1 image(s) may be provided in one request." } }, { status: 400 });
			}
			if (FAKE_UNSUITABLE[body.model] && options.unsuitableImagePath) {
				const unsuitable = readFileSync(options.unsuitableImagePath).toString("base64");
				if (requests[requests.length - 1].raw.some((message) => message.includes(unsuitable))) return Response.json({ error: { message: FAKE_UNSUITABLE[body.model] } }, { status: 400 });
			}
			const base = { id: "fake", object: "chat.completion.chunk", created: 0, model: body.model };
			const sse = (payload: unknown) => encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
			// `fake-afold` asks to compact with 100k of its 128k window filled, as an agent near the limit does: dev3's compact
			// guard lets that request run, while pi itself compacts only past 111.6k.
			const nearFull = body.model === "fake-afold" && (body.tools ?? []).length > 0 && messageText([...messages].reverse().find((m) => m.role === "user")).startsWith("afold-compact");
			// `fake-coordinator` reports what it was really sent, at 4 characters a token, so an edit shows only once it left the request.
			const sent = requests[requests.length - 1].measured !== undefined ? (requests[requests.length - 1].measured as number) : body.model === "fake-coordinator" || body.model === "fake-skill" ? Math.round(requests[requests.length - 1].raw.join("").length / 4) : null;
			const usage = (prompt: number) => (sent !== null ? { prompt_tokens: sent, completion_tokens: answered, total_tokens: sent + answered } : nearFull ? { prompt_tokens: 100_000, completion_tokens: 5, total_tokens: 100_005 } : { prompt_tokens: prompt, completion_tokens: 5, total_tokens: prompt + 5 });
			const toolCalls = (calls: { name: string; args: unknown }[], finish = "tool_calls") => [
				sse({
					...base,
					choices: [
						{
							index: 0,
							delta: {
								role: "assistant",
								tool_calls: calls.map((c, index) => ({
									index,
									id: `call_${c.name}_${body.model === "fake-skill" || body.model === "fake-measured" ? requests.length : messages.length}_${index}`,
									type: "function",
									function: { name: c.name, arguments: JSON.stringify(c.args) },
								})),
							},
							finish_reason: null,
						},
					],
				}),
				sse({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: usage(10) }),
			];
			const text = (...chunks: string[]) => [
				...chunks.map((content) => sse({ ...base, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })),
				sse({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: usage(20) }),
			];
			// A read tool's image arrives as a user message after the tool result: still "after a tool".
			const isPrompt = (m: ChatMessage) =>
				m.role === "user" &&
				!isQuestionNote(m) &&
				!messageText(m).startsWith("[dev3 task watch]") &&
				(typeof m.content === "string" || !(m.content as { type: string }[]).some((c) => c.type === "image_url"));
			let promptIndex = -1;
			messages.forEach((m, i) => {
				if (isPrompt(m)) promptIndex = i;
			});
			const afterTool = messages.slice(promptIndex + 1).some((m) => m.role === "tool");

			// Thinking first, as reasoning-capable endpoints stream it, then the answer's own parts.
			const reasoning = (...chunks: string[]) =>
				chunks.map((reasoning_content) => sse({ ...base, choices: [{ index: 0, delta: { role: "assistant", reasoning_content }, finish_reason: null }] }));
			let parts: Uint8Array[];
			let hang = false;
			if ((body.model === "fake-bash" || options.scripted?.includes(body.model)) && options.bashReply) {
				const command = await options.bashReply(requests.length, messages.map((m) => ({ role: m.role, text: messageText(m) })));
				if (command && typeof command === "object" && "status" in command) return new Response("refused by the script", { status: command.status });
				hang = !!command && typeof command === "object" && "text" in command && command.hang === true;
				const before: { think?: string; say?: string } = command && typeof command === "object" && "calls" in command ? command : {};
				parts = command === null ? text("finished without replay")
					: typeof command === "object" && "text" in command ? text(command.text)
					: typeof command === "object" && !Array.isArray(command) ? toolCalls(command.calls)
					: toolCalls([command].flat().map(cmd => ({ name: "bash", args: { command: cmd } })));
				parts = [...(before.think ? reasoning(before.think) : []), ...(before.say ? text(before.say).slice(0, 1) : []), ...parts];
			} else if (body.model === "fake-flaky") {
				const calls = messages.slice(promptIndex + 1).filter((m) => m.role === "assistant").length;
				parts =
					calls === 0
						? toolCalls([{ name: "bash", args: { command: "echo flaky" } }])
						: !flakyFailed && calls === 1
							? (flakyFailed = true, [
									sse({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "half" }, finish_reason: null }] }),
									sse({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "error" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
								])
							: text("done after a retry");
			} else if (body.model === "fake-subagent") {
				// H9: the prompt `spawn <model>[:<role>][@<effort>] …` starts one subagent per word in one message; after them it echoes their results.
				// The model and effort are the user's: the host of the scenario reads them from the same words (`childHost`).
				const spawns = messageText(messages[promptIndex]).replace(/^.*?spawn\s*/s, "").split(/\s+/).filter(Boolean);
				parts = afterTool
					? text(`parent got: ${messages.slice(promptIndex + 1).filter((m) => m.role === "tool").map(messageText).join(" || ")}`)
					: toolCalls(
							spawns.map((spawn, index) => {
								const [, role = "worker"] = spawn.split("@")[0].split(":");
								return { name: "subagent", args: { task: `child task ${index}`, label: `child ${index}`, role } };
							}),
						);
			} else if (body.model === "fake-context") {
				// H10a: the prompt `context <drop|replace> <needle>[ :: <text>]` lists the context, then edits the first listed
				// entry whose line holds the needle, then answers.
				// `context-loop …` runs a bash step first, so the edit lands on a finished step of the same turn (review 2686 W2).
				// `context-pair …` sends the edit with a bash call beside it (`-slow`: one that sleeps), for the park and stop paths.
				const matched = messageText(messages[promptIndex]).match(/^context(-loop|-pair-slow|-pair)?\s+(\S+)\s+(.*)$/s);
				const [, mode, action = "drop", rest = ""] = matched ?? [];
				const loop = mode === "-loop";
				const beside = mode === "-pair" ? [{ name: "bash", args: { command: "echo pair-ran" } }] : mode === "-pair-slow" ? [{ name: "bash", args: { command: "sleep 5; echo slow-ran" } }] : [];
				const [needle, replacement] = rest.split(" :: ");
				const tools = messages.slice(promptIndex + 1).filter((m) => m.role === "tool");
				const step = tools.length - (loop ? 1 : 0);
				const listed = step === 1 ? messageText(tools[tools.length - 1]).split("\n").find((line) => line.includes(needle.trim())) : undefined;
				const id = listed?.match(/^\[([^\]]+)\]/)?.[1] ?? "missing";
				parts = !matched
					? text("noted")
					: step < 0
						? toolCalls([{ name: "bash", args: { command: FAKE_CONTEXT_LOOP_COMMAND } }])
						: step === 0
							? toolCalls([{ name: "context_list", args: { limit: 50 } }])
							: step === 1
								? toolCalls([{ name: "context_edit", args: { edits: [{ id, action, ...(replacement ? { text: replacement } : {}) }] } }, ...beside])
								: text(`edited: ${messageText(tools[tools.length - 1])}`);
			} else if (body.model === "fake-coordinator") {
				// A compliant agent: it cleans only while the newest meter line asks, one topic per batch, then works on. What it
				// does is scripted; what the meter asks, what an edit frees and what the usage reads are the real host's.
				// `fill <label> <tokens>` runs bash output of that size; `coordinate <n>` takes at most n batches, then two steps.
				const prompt = messageText(messages[promptIndex]);
				const after = messages.slice(promptIndex + 1);
				const tools = after.filter((m) => m.role === "tool");
				const newest = messageText(tools[tools.length - 1]);
				const [, label = "", size = "0"] = prompt.match(/^fill (\S+) (\d+)/) ?? [];
				const batches = Number(prompt.match(/^coordinate (\d+)/)?.[1] ?? 0);
				const count = (pattern: RegExp) => tools.filter((m) => pattern.test(messageText(m))).length;
				const asked = (meters[meters.length - 1] ?? "").includes("context_edit/context_fold");
				const stale = [...newest.matchAll(/^\[([^\]]+)\] tool result .*\b(stale-\d+)/gm)];
				const topic = stale.map((match) => match[2]).sort()[0];
				parts = label
					? tools.length === 0
						? toolCalls(Array.from({ length: Math.ceil(Number(size) / 11_000) }, (_, at) => ({ name: "bash", args: { command: fakeFillCommand(label, Math.min(11_000, Number(size) - at * 11_000)) } })))
						: text("filled")
					: topic
						? toolCalls([{ name: "context_edit", args: { edits: stale.filter((match) => match[2] === topic).map((match) => ({ id: match[1], action: "replace", text: "handled" })) } }])
						: asked && count(/^Queued /) < batches
							? toolCalls([{ name: "context_list", args: { limit: 8 } }])
							: count(/^working/) < 2
								? toolCalls([{ name: "bash", args: { command: "echo working" } }])
								: text("reported");
			} else if (body.model === "fake-fold") {
				// Request 1: lists the context, folds the first block of a user message it lists, then reads the original
				// back by lines twice, and answers.
				const tools = messages.slice(promptIndex + 1).filter((m) => m.role === "tool");
				const listed = tools[0] ? messageText(tools[0]).split("\n").find((line) => line.includes("block in a user message")) : undefined;
				const id = listed?.match(/^\[([^\]]+)\]/)?.[1] ?? "missing";
				parts =
					tools.length === 0
						? toolCalls([{ name: "context_list", args: {} }])
						: tools.length === 1
							? toolCalls([{ name: "context_edit", args: { edits: [{ id, action: "fold", text: FAKE_FOLD_SUMMARY }] } }])
							: tools.length === 2
								? toolCalls([{ name: "context_read", args: { id, offset: 1000, limit: 50 } }])
								: tools.length === 3
									? toolCalls([{ name: "context_read", args: { id, offset: 1050, limit: 50 } }])
									: text("read on");
			} else if (body.model === "fake-topic") {
				// Request 2: `topic-work <n>` runs one bash call and answers; `topic-fold` lists the context, folds its first two
				// finished turns into one summary keeping the first one's words, reads the folded topic back, and answers.
				const prompt = messageText(messages[promptIndex]);
				const tools = messages.slice(promptIndex + 1).filter((m) => m.role === "tool");
				const work = prompt.match(/^topic-work (\S+)/)?.[1];
				const turns = tools[0] ? [...messageText(tools[0]).matchAll(/^\[([^\]]+)\] turn · /gm)].map((match) => match[1]) : [];
				const [from = "missing", to = "missing"] = turns;
				parts = work
					? tools.length === 0
						? toolCalls([{ name: "bash", args: { command: fakeTopicCommand(work) } }])
						: text(`work ${work} done`)
					: !prompt.startsWith("topic-fold")
						? text("carrying on")
						: tools.length === 0
							? toolCalls([{ name: "context_list", args: {} }])
							: tools.length === 1
								? toolCalls([{ name: "context_fold", args: { from, to, ...FAKE_TOPIC_SUMMARY, keep: [from] } }])
								: tools.length === 2
									? toolCalls([{ name: "context_read", args: { id: `${from}/topic` } }])
									: text("topic folded");
			} else if (body.model === "fake-watch") {
				// Native Task Watch: the prompt `watch <json>` calls task_watch with those arguments once, then echoes its result.
				const args = messageText(messages[promptIndex]).match(/^watch (\{.*\})$/s)?.[1];
				const tools = messages.slice(promptIndex + 1).filter((m) => m.role === "tool");
				parts = !args ? text("watching") : tools.length === 0 ? toolCalls([{ name: "task_watch", args: JSON.parse(args) }]) : text(`watch got: ${messageText(tools[0])}`);
			} else if (body.model === "fake-terminal") {
				// The prompt `terminal <json>` calls read_terminal with those arguments once, then echoes its result.
				const args = messageText(messages[promptIndex]).match(/^terminal (\{.*\})$/s)?.[1];
				const tools = messages.slice(promptIndex + 1).filter((m) => m.role === "tool");
				parts = !args ? text("no terminal asked") : tools.length === 0 ? toolCalls([{ name: "read_terminal", args: JSON.parse(args) }]) : text(`terminal got: ${messageText(tools[0])}`);
			} else if (body.model === "fake-search") {
				// The prompt `<tool> <json>` calls that tool with those arguments once, then echoes its result.
				const [, name, args] = messageText(messages[promptIndex]).match(/^(grep|find) (\{.*\})$/s) ?? [];
				const tools = messages.slice(promptIndex + 1).filter((m) => m.role === "tool");
				parts = !name ? text("no search asked") : tools.length === 0 ? toolCalls([{ name, args: JSON.parse(args) }]) : text(messageText(tools[0]));
			} else if (body.model === "fake-afold") {
				// Abort-then-fold (seq 3046): `afold-work <n>` runs one bash call;
				// `afold-fold` lists, folds its first two finished turns in two separate calls, lists again and reads both back.
				const prompt = messageText(messages[promptIndex]);
				const tools = messages.slice(promptIndex + 1).filter((m) => m.role === "tool");
				// A peer agent's message carries the command inside its envelope, beside a board snapshot.
				const work = prompt.match(/(?:^|\n)afold-work (\S+)/)?.[1];
				const turns = tools[0] ? [...messageText(tools[0]).matchAll(/^\[([^\]]+)\] turn · /gm)].map((match) => match[1]) : [];
				// `afold-fold <a> <b>` folds the a-th and b-th finished turns it lists (default 0 and 1).
				const picks = (prompt.match(/^afold-fold (\d+) (\d+)/) ?? ["", "0", "1"]).slice(1).map(Number);
				const [first = "missing", second = "missing"] = picks.map((pick) => turns[pick]);
				parts =
					(body.tools ?? []).length === 0
						? text(FAKE_AFOLD_SUMMARY)
						: work
								? tools.length === 0
									? toolCalls([{ name: "bash", args: { command: fakeTopicCommand(`afold-${work}`) } }])
									: text(`work ${work} done`)
									: prompt.startsWith("afold-span")
										? // One fold over the first three finished turns, keeping nothing, then a read of it.
											tools.length === 0
											? toolCalls([{ name: "context_list", args: {} }])
											: tools.length === 1
												? toolCalls([{ name: "context_fold", args: { from: turns[0] ?? "missing", to: turns[2] ?? "missing", ...FAKE_AFOLD_TOPICS[0] } }])
												: tools.length === 2
													? toolCalls([{ name: "context_read", args: { id: `${turns[0] ?? "missing"}/topic` } }])
													: text("folded the span")
									: !prompt.startsWith("afold-fold")
										? text("carrying on")
										: tools.length === 0
											? toolCalls([{ name: "context_list", args: {} }])
											: tools.length === 1
												? toolCalls([{ name: "context_fold", args: { from: first, to: first, ...FAKE_AFOLD_TOPICS[0], keep: [first] } }])
												: tools.length === 2
													? toolCalls([{ name: "context_fold", args: { from: second, to: second, ...FAKE_AFOLD_TOPICS[1], keep: [second] } }])
													: tools.length === 3
														? toolCalls([{ name: "context_list", args: {} }])
														: tools.length === 4
															? toolCalls([{ name: "context_read", args: { id: `${first}/topic` } }])
															: tools.length === 5
																? toolCalls([{ name: "context_read", args: { id: `${second}/topic` } }])
																: text("folded both");
			} else if (body.model === "fake-skill" || body.model === "fake-measured") {
				const listings = messages.filter((m) => m.role === "tool").map(messageText).filter((said) => /^\[[^\]]+\] (?:turn|tool result|reply|block in a user message) · /m.test(said));
				const find = (wanted: string) => /^\[([^\]]+)\]/.exec((listings[listings.length - 1] ?? "").split("\n").find((line) => line.startsWith("[") && line.includes(wanted)) ?? "")?.[1] ?? "missing";
				const fill = (value: unknown): unknown =>
					typeof value === "string" && value.startsWith("$context:") ? find(value.slice("$context:".length))
					: Array.isArray(value) ? value.map(fill)
					: value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, each]) => [key, fill(each)]))
					: value;
				const step = (body.tools ?? []).length === 0 ? null : skillScript.shift();
				parts = step === null ? text(FAKE_SKILL_SUMMARY) : step ? toolCalls(step.map((call) => ({ name: call.name, args: fill(call.args) }))) : text("skills done");
			} else if (body.model === "gpt-6.10-luna") {
				if (messageText(last).includes("Additional focus: fail luna")) return new Response("Model unavailable", { status: 404 });
				parts = text(FAKE_COMPACT_SUMMARY);
			} else if (body.model === "fake-compact") {
				// An agent with the old habit: "please compact" calls `compact`, a tool it no longer has, once, then works on.
				const wants = messageText(messages[promptIndex]).startsWith("please compact");
				const rounds = messages.slice(promptIndex + 1).filter((m) => m.role === "assistant").length;
				parts =
					(body.tools ?? []).length === 0
						? text(FAKE_COMPACT_SUMMARY)
						: wants && rounds === 0
							? toolCalls([{ name: "compact", args: {} }])
							: wants && rounds === 1
								? toolCalls([{ name: "bash", args: { command: "echo went-on" } }])
								: text("done");
			} else if (body.model === "fake-chunks") {
				parts =
					(body.tools ?? []).length === 0
						? text(FAKE_COMPACT_SUMMARY)
						: messages[messages.length - 1].role === "tool" || afterTool
							? text("read it")
							: toolCalls([{ name: "read", args: { path: FAKE_CHUNKS_FILE } }]);
			} else if (body.model === "fake-park-length" || body.model === "fake-park-stop") {
				// Review 2577 W1: calls in a message cut at the token limit (pi fails them), or under a plain `stop` (pi runs them).
				const rounds = messages.slice(promptIndex + 1).filter((m) => m.role === "assistant").length;
				parts =
					rounds === 0
						? toolCalls([{ name: "bash", args: { command: FAKE_PARK_COMMAND } }, { name: "read", args: { path: "README.md" } }], body.model === "fake-park-length" ? "length" : "stop")
						: text("done");
			} else if (body.model === "fake-park" || body.model === "fake-park-unknown") {
				// Parks once (a gated bash with a read beside it); after that, echoes what the turn was told.
				const parkedBefore = messages
					.slice(0, promptIndex)
					.some((m) => ((m as { tool_calls?: { function?: { arguments?: string } }[] }).tool_calls ?? []).some((call) => call.function?.arguments?.includes(FAKE_PARK_FILE)));
				const rounds = messages.slice(promptIndex + 1).filter((m) => m.role === "assistant").length;
				const lastAssistant = messages.map((m) => m.role).lastIndexOf("assistant");
				const told = messages
					.slice(lastAssistant + 1)
					.filter((m) => m.role === "user")
					.map(messageText)
					.join(" | ");
				const siblings = body.model === "fake-park-unknown" ? [{ name: "read_file_that_does_not_exist", args: { path: "x" } }] : [];
				parts = parkedBefore
					? text(`told: ${told}`)
					: rounds === 0
						? toolCalls([{ name: "bash", args: { command: FAKE_PARK_COMMAND } }, { name: "read", args: { path: "README.md" } }, ...siblings])
						: rounds === 1
							? toolCalls([{ name: "bash", args: { command: `echo acted-before-the-approval > ${FAKE_ASK_GHOST_FILE}` } }])
							: text("done");
			} else if (body.model === "fake-ask") {
				const said = messageText(messages[promptIndex]);
				const results = messages.slice(promptIndex + 1).filter((m) => m.role === "tool").map(messageText);
				parts = said.startsWith(ANSWER_PREFIX)
					? text(`You answered: ${said.split("\n\n").slice(1).join(" ")}`)
					: afterTool
						? text(`still going: ${results.join(" | ")}`)
						: toolCalls([
								{ name: "ask_user", args: FAKE_ASK_QUESTION },
								{ name: "bash", args: { command: `echo independent-work >> ${FAKE_ASK_GHOST_FILE}` } },
							]);
			} else if (body.model === "fake-steer") {
				const said = messageText(messages[promptIndex]);
				parts = said.startsWith("steer:") || said.startsWith("after:") || said.startsWith(FAKE_STEER_AGENT_ENVELOPE) || said.startsWith(ANSWER_PREFIX)
					? text(`${said.startsWith("after:") ? "after" : "steered"}: ${said}`)
					: said.includes("ask me") && !afterTool
						? toolCalls([{ name: "ask_user", args: FAKE_ASK_QUESTION }])
						: afterTool || said.includes("final")
						? text("final answer")
						: toolCalls([{ name: "bash", args: { command: `sleep ${FAKE_STEER_TOOL_MS / 1000}; echo slept` } }]);
			} else if (body.model === "fake-think" && !afterTool) {
				parts = [...reasoning(...FAKE_THINKING), ...toolCalls([{ name: "bash", args: { command: FAKE_THINK_COMMAND } }])];
			} else if (body.model === "fake-topics") {
				parts = !afterTool && messageText(messages[promptIndex]).startsWith("work") ? toolCalls([{ name: "bash", args: { command: "sleep 1" } }]) : text(...FAKE_TOPICS_REPLY);
			} else if (body.model === "fake-markdown") {
				parts = text(...FAKE_MARKDOWN_REPLY);
			} else if (body.model === "fake-mcp") {
				// Finds, loads and calls every MCP `echo` tool once, then says what they answered (or which tools it saw).
				const offered = (body.tools ?? []).map((t) => t.function?.name ?? "");
				const echoes = offered.filter((name) => /^mcp__.+__echo$/.test(name));
				const results = messages.slice(promptIndex + 1).filter((m) => m.role === "tool").map(messageText);
				const found = [...(results[0] ?? "").matchAll(/^- (mcp__\S+__echo)\b/gm)].map((match) => match[1]);
				parts = echoes.length > 0 && (results.length === 0 || results.length === 2)
					? toolCalls(echoes.map((name) => ({ name, args: { text: "ping" } })))
					: results.length === 0 && offered.includes("tool_search")
						? toolCalls([{ name: "tool_search", args: { queries: ["echo"] } }])
						: results.length === 1 && found.length > 0
							? toolCalls([{ name: "tool_load", args: { ids: found } }])
							: text(results.length ? `mcp said: ${results.join(" | ")}` : `no mcp tools; offered: ${offered.join(",")}`);
			} else if (body.model === "fake-refuse-tool-image" && !afterTool && messageText(messages[promptIndex]).startsWith("read")) {
				parts = toolCalls([{ name: "read", args: { path: options.imagePath ?? "missing.png" } }]);
			} else if (afterTool || body.model === "fake-refuse-tool-image" || body.model === "fake-refuse-second" || FAKE_UNSUITABLE[body.model] || body.model === "fake-text" || body.model === "fake-vision" || body.model === "fake-slow" || body.model === "fake-reasoning") {
				parts = text(`done after ${messages.length} messages`);
			} else if (body.model === "fake-read-big") {
				// A summary request has no tools.
				parts = (body.tools ?? []).length === 0 ? text("Summary: the user is reading big.txt.") : toolCalls([{ name: "read", args: { path: FAKE_BIG_FILE } }]);
			} else if (body.model === "fake-ext") {
				parts = toolCalls([{ name: "contract_echo", args: { text: "hi" } }]);
			} else if (body.model === "fake-codemode") {
				parts = toolCalls([{ name: "codemode", args: { code: "return 6 * 7;" } }]);
			} else if (body.model === "fake-image" || body.model === "fake-refuse-image") {
				parts = toolCalls([{ name: "read", args: { path: options.imagePath ?? "missing.png" } }]);
			} else if (body.model === "fake-abort-batch") {
				parts = afterTool
					? text(`parent got: ${messages.slice(promptIndex + 1).filter((m) => m.role === "tool").map(messageText).join(" || ")}`)
					: toolCalls([
							{ name: "bash", args: { command: FAKE_ABORT_LONG_COMMAND } },
							{ name: "subagent", args: { task: "run the slow child command", label: "slow child", role: "worker" } },
							...FAKE_ABORT_SIBLINGS.map((command) => ({ name: "bash", args: { command } })),
						]);
			} else if (body.model === "fake-abort-child") {
				parts = afterTool ? text("child finished") : toolCalls([{ name: "bash", args: { command: FAKE_ABORT_CHILD_COMMAND } }]);
			} else if (body.model === "fake-batch") {
				parts = toolCalls([
					{ name: "read", args: { path: "README.md" } },
					{ name: "bash", args: { command: "echo batch" } },
				]);
			} else if (body.model === "fake-stream") {
				// For a viewer: a command whose output arrives line by line, as a build's does.
				parts = toolCalls([{ name: "bash", args: { command: "for i in $(seq 1 12); do echo build step $i; sleep 0.5; done" } }]);
			} else if (body.model === "fake-sleep") {
				parts = toolCalls([{ name: "bash", args: { command: `sleep ${FAKE_SLEEP_MS / 1000}; echo slept` } }]);
			} else if (body.model === "fake-hold") {
				parts = toolCalls([{ name: "bash", args: { command: `sleep ${FAKE_HOLD_MS / 1000}; echo held` } }]);
			} else if (body.model === "fake-shell-env") {
				parts = toolCalls([{ name: "bash", args: { command: "echo GEMINI_API_KEY=$GEMINI_API_KEY" } }]);
			} else if (body.model === "fake-env") {
				const vars = ["PI_CODING_AGENT_DIR", "ACCOUNT_ONLY", "TASK_ONLY", "PI_OFFLINE", "PI_SKIP_VERSION_CHECK", "PI_TELEMETRY", "DEV3_SUBAGENT", "AWS_CONFIG_FILE"];
				parts = toolCalls([{ name: "bash", args: { command: `echo ${vars.map((v) => `${v}=$${v}`).join(" ")}` } }]);
			} else {
				parts = toolCalls([{ name: "bash", args: { command: "echo hello-from-tool task=$DEV3_TASK_ID" } }]);
			}
			const slowSummary = (body.model === "gpt-6.10-luna" || body.model === "fake-compact" || body.model === "fake-afold") && (body.tools ?? []).length === 0 && messages.some((m) => messageText(m).includes(`Additional focus: ${FAKE_COMPACT_SLOW_INSTRUCTIONS}`));
			const steerSaid = messageText(messages[promptIndex]);
			const steerFinal = body.model === "fake-steer" && !afterTool && (steerSaid.includes("final") || steerSaid.includes("ask me")) && !steerSaid.startsWith("steer:");
			const delay = body.model === "fake-slow" || slowSummary ? (options.slowMs ?? FAKE_SLOW_MS) : steerFinal ? FAKE_STEER_FINAL_MS : 0;
			const gap = body.model === "fake-markdown" ? (options.markdownChunkMs ?? 0) : 0;
			const stream = new ReadableStream({
				async start(controller) {
					if (delay) await Promise.race([Bun.sleep(delay), new Promise<void>((release) => held.push(release))]);
					try {
						if (options.streamBarrier) {
							controller.enqueue(text("streaming")[0]);
							await options.streamBarrier;
						}
						for (const part of parts) {
							controller.enqueue(part);
							if (gap) await Bun.sleep(gap);
							if (hang) return;
						}
						controller.enqueue(encoder.encode("data: [DONE]\n\n"));
						controller.close();
					} catch {
						// The client aborted mid-stream.
					}
				},
			});
			return new Response(stream, { headers: { "content-type": "text/event-stream" } });
		},
	});
	return {
		baseUrl: `http://127.0.0.1:${server.port}/v1`,
		codexModelRequests,
		strayRequests,
		skillScript,
		get count() { return control.count; },
		set count(count) { control.count = count; },
		get failOnceAtStepsLeft() { return control.failOnceAtStepsLeft; },
		set failOnceAtStepsLeft(left) { control.failOnceAtStepsLeft = left; },
		requests,
		releaseHeld: () => held.splice(0).forEach((release) => release()),
		stop: () => server.stop(true),
	};
}

/** Everything a request carries as `fake-measured` counts it: every message's text and calls, images, tool schemas. */
function measureRequest(body: { messages?: ChatMessage[]; tools?: unknown[] }, count: (text: string) => number): number {
	let sum = MEASURED_OVERHEAD_TOKENS + count(JSON.stringify(body.tools ?? []));
	for (const message of (body.messages ?? []) as (ChatMessage & { tool_calls?: unknown })[]) {
		const images = Array.isArray(message.content) ? (message.content as { type: string }[]).filter((part) => part.type === "image_url").length : 0;
		sum += 4 + count(messageText(message)) + (message.tool_calls ? count(JSON.stringify(message.tool_calls)) : 0) + images * MEASURED_IMAGE_TOKENS;
	}
	return sum;
}

/** The strict `boundary-<N>k` provider ({@link BoundaryCount}). */
function boundaryResponse(
	body: { model: string; messages?: ChatMessage[]; tools?: unknown[]; max_tokens?: number; max_completion_tokens?: number },
	window: number,
	log: FakeRequestLog,
	encoder: TextEncoder,
): Response {
	const all = (body.messages ?? []) as (ChatMessage & { tool_calls?: { function?: { name?: string; arguments?: string } }[] })[];
	const texts = all.map(boundaryText);
	const chars = texts.reduce((sum, text) => sum + text.length, 0);
	const input = Math.ceil(chars / 3.5) + markerSum(texts, "overcount");
	const maxTokens = body.max_completion_tokens ?? body.max_tokens ?? null;
	const summary = (body.tools ?? []).length === 0;
	const conversation = all.filter((m) => m.role !== "system" && m.role !== "developer" && !isMeter(m) && !isResponseStyle(m));
	let promptIndex = -1;
	conversation.forEach((m, i) => {
		if (m.role === "user") promptIndex = i;
	});
	const prompt = messageText(conversation[promptIndex]);
	const afterTool = conversation.slice(promptIndex + 1).some((m) => m.role === "tool");
	const count: BoundaryCount = { window, input, maxTokens, summary, refused: false, completion: 0, finish: null };
	log.boundary = count;
	if (input + (maxTokens ?? 0) > window) {
		count.refused = true;
		const asked = maxTokens === null ? `your messages resulted in ${input} tokens` : `you requested ${input + maxTokens} tokens (${input} in the messages, ${maxTokens} in the completion)`;
		const message = `This model's maximum context length is ${window} tokens. However, ${asked}. Please reduce the length of the messages or completion.`;
		return Response.json({ error: { message, type: "invalid_request_error", param: "messages", code: "context_length_exceeded" } }, { status: 400 });
	}
	const base = { id: "fake", object: "chat.completion.chunk", created: 0, model: body.model };
	const sse = (payload: unknown) => encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
	const finish = (reason: string, completion: number) => {
		count.completion = completion;
		count.finish = reason;
		return sse({ ...base, choices: [{ index: 0, delta: {}, finish_reason: reason }], usage: { prompt_tokens: input, completion_tokens: completion, total_tokens: input + completion } });
	};
	const jumps = Number(prompt.match(/\bjump:(\d+)/)?.[1] ?? 0);
	let parts: Uint8Array[];
	if (!summary && jumps > 0 && !afterTool) {
		const calls = Array.from({ length: jumps }, (_, index) => ({ index, id: `call_jump_${conversation.length}_${index}`, type: "function", function: { name: "bash", arguments: JSON.stringify({ command: BOUNDARY_JUMP_COMMAND }) } }));
		parts = [sse({ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: calls }, finish_reason: null }] }), finish("tool_calls", 10)];
	} else {
		const wanted = summary ? 50 : Number(prompt.match(/\breply:(\d+)/)?.[1] ?? 5);
		const completion = maxTokens === null ? wanted : Math.min(wanted, maxTokens);
		const reply = summary ? BOUNDARY_SUMMARY : `answered ${completion} tokens`;
		parts = [sse({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: reply }, finish_reason: null }] }), finish(completion < wanted ? "length" : "stop", completion)];
	}
	const stream = new ReadableStream({
		start(controller) {
			for (const part of parts) controller.enqueue(part);
			controller.enqueue(encoder.encode("data: [DONE]\n\n"));
			controller.close();
		},
	});
	return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}
