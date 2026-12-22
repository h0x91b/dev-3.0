/**
 * A fake OpenAI-compatible streaming endpoint on 127.0.0.1, one behaviour per model id, so
 * harness contract tests run real pi turns with no credentials and no network. Started from
 * S0's fixture (decisions/2026/12/09/own-harness-design.md, S0 report).
 *
 * Per model, the first request of a run answers with tool call(s), and any request after a
 * tool result answers with text, so a run is: request → tool → request → text.
 */

export interface FakeRequestLog {
	model: string;
	/** Messages the model received, system prompt included. */
	messages: number;
	lastRole?: string;
	/** The last message's text: shows whether pi expanded a prompt template. */
	lastText: string;
	tools: string[];
	/** The bearer token pi sent: proves where the account's API key came from. */
	authorization: string;
	/** The system prompt, which carries the context files pi loaded. */
	system: string;
	/** The dev3 meter lines the call carried (`meter.ts`), in order. */
	meters: string[];
	/** Every message exactly as sent, meters included: shows whether each request extends the one before it. */
	raw: string[];
	/** The effort pi asked for (`reasoning_effort`); absent when it sent none. */
	reasoningEffort?: string;
	/** When the request landed, on this thread's `performance.now()`: a held answer's wait starts here. */
	receivedAt: number;
	/** A `boundary-<N>k` model's own count of the request and what pi let it answer with. */
	boundary?: BoundaryCount;
}

/**
 * `boundary-<N>k` models are a strict provider with an N-thousand-token window, as OpenAI's own API is: the input is
 * counted as pi estimates it (characters / 3.5) plus any `overcount:<n>` marker (what the provider counts above pi's
 * estimate), and a request whose input plus `max_tokens` passes the window is refused as a context overflow. A
 * prompt's `reply:<n>` asks for an n-token answer, cut at `max_tokens` with `length`; `jump:<k>` makes k parallel bash
 * calls of about 13k tokens of real output each. A summary request (no tools) answers with a short summary.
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
/** One `jump` call's output: 450 lines of 101 characters, under the bash tool's 50 KB / 2,000-line cut, about 13k tokens. */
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
	stop(): void;
}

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
	/** How long `fake-slow` waits before streaming. */
	slowMs?: number;
	/** The pause between `fake-markdown`'s chunks, so a viewer sees the reply stream in. */
	markdownChunkMs?: number;
	/** Override fake-bash per request. Await a barrier to hold a call; null finishes the turn. */
	streamBarrier?: Promise<void>;
	/** Bash commands to run, other tool calls (`{ calls }`, e.g. an `ask_user`), or null to finish with text. */
	bashReply?: (requestNumber: number) => Promise<string | string[] | { calls: { name: string; args: unknown }[] } | null>;
}

export const FAKE_MODELS = [
	"fake-bash",
	"fake-text",
	"fake-markdown",
	"fake-think",
	"fake-ext",
	"fake-codemode",
	"fake-image",
	"fake-vision",
	"fake-slow",
	"fake-batch",
	"fake-env",
	"fake-shell-env",
	"fake-sleep",
	"fake-hold",
	"fake-stream",
	"fake-ask",
	"fake-ask-unknown",
	"fake-ask-invalid",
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
	"fake-abort-batch",
	"fake-abort-child",
] as const;

/** The account's `models.json` for this endpoint. */
export function fakeModelsJson(baseUrl: string, apiKey = "fake"): string {
	const models = FAKE_MODELS.map((id) =>
		id === "fake-image" || id === "fake-vision"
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

/** `fake-ask`: the question it asks with `ask_user`, alongside a `bash` call the batch rule must block. */
export const FAKE_ASK_QUESTION = { question: "Which database should I set up?", options: ["Postgres", "SQLite"] };
export const FAKE_ASK_BLOCKED_COMMAND = "echo ran-before-the-answer";
/** What `fake-ask` tries to ask in a run beside its waiting question when that run's message says "ask again". */
export const FAKE_ASK_SECOND_QUESTION = { question: "Which port should it listen on?", options: ["3000", "8080"] };
/** What `fake-ask` gives as its reason when a message beside its question says "withdraw". */
export const FAKE_WITHDRAW_REASON = "You settled on SQLite in the brief";
/** What a run that went on past its question would do: write this file into the worktree. */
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
/** `fake-afold`: what each of its two folds says, and the summary its compact writes. */
export const FAKE_AFOLD_TOPICS = [
	{ done: "first topic: wrote the parser", decided: "keep tabs", open: "nothing" },
	{ done: "second topic: wrote the printer", decided: "no colours", open: "a flag for width" },
];
export const FAKE_AFOLD_SUMMARY = "Summary: two topics of work so far.";
/** `fake-compact`: what it asks the summary to keep, and the summary it writes when pi asks for one. */
export const FAKE_COMPACT_INSTRUCTIONS = "keep the open task list";
export const FAKE_COMPACT_SUMMARY = "Summary: the user asked twice; nothing is open.";
/** Asked for by a prompt that says "slowly": its summary request waits `slowMs`, so a stop lands during it. */
export const FAKE_COMPACT_SLOW_INSTRUCTIONS = "keep it slow";
/** `fake-resume` reads this file two lines at a time and compacts after the first chunk with the next step. */
export const FAKE_RESUME_FILE = "chunks.txt";
export const FAKE_RESUME_INSTRUCTIONS = `Goal: read ${FAKE_RESUME_FILE} in chunks. Next step: read ${FAKE_RESUME_FILE} from line 3`;
/** `fake-read-big` reads this file: its output alone outgrows a small window, so pi compacts mid-run. */
export const FAKE_BIG_FILE = "big.txt";
const RESUMED_PROMPT = "[dev3] The conversation was compacted at your request.";
const SUMMARY_PREFIX = "The conversation history before this point was compacted into the following summary:";

type ChatMessage = { role: string; content: unknown };

function isMeter(message: ChatMessage): boolean {
	return message.role === "user" && messageText(message).startsWith("[dev3 meter]");
}

/** dev3's note beside a prompt sent while a question waits (`question-note.ts`): read the way a model would. */
function questionNote(message: ChatMessage | undefined): "aside" | "answer" | "dismissed" | null {
	if (message?.role !== "user") return null;
	const said = messageText(message);
	if (said.startsWith("[dev3] The user dismissed your question ")) return "dismissed";
	if (said.startsWith("[dev3] The message above is from another agent, ")) return "aside";
	if (!said.startsWith("[dev3] The user's message above ")) return null;
	return said.includes("is not their answer") ? "aside" : "answer";
}

/**
 * The run `fake-ask` is in when dev3's newest question note is an aside: the user's message before it (images
 * counted), what the user steered in since, the newest tool result, and how many replies the run has given.
 */
function besideQuestionRun(messages: ChatMessage[]): { said: string; images: number; steers: string[]; toolText: string; rounds: number } | null {
	let note = -1;
	messages.forEach((m, i) => {
		if (questionNote(m) !== null) note = i;
	});
	if (note < 1 || questionNote(messages[note]) !== "aside") return null;
	const typed = messages[note - 1];
	const after = messages.slice(note + 1);
	const tools = after.filter((m) => m.role === "tool");
	return {
		said: messageText(typed),
		images: Array.isArray(typed.content) ? (typed.content as { type: string }[]).filter((c) => c.type === "image_url").length : 0,
		steers: after.filter((m) => m.role === "user" && !isMeter(m) && !isResponseStyle(m) && messageText(m).trim() !== "").map(messageText),
		toolText: tools.length ? messageText(tools[tools.length - 1]) : "",
		rounds: after.filter((m) => m.role === "assistant").length,
	};
}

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
	const codexModelRequests: FakeOpenAI["codexModelRequests"] = [];
	const strayRequests: string[] = [];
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
			const meters = (body.messages ?? []).filter(isMeter).map(messageText);
			const messages = (body.messages ?? []).filter((m) => !isMeter(m) && !isResponseStyle(m));
			const last = messages[messages.length - 1];
			requests.push({
				receivedAt: performance.now(),
				model: body.model,
				messages: messages.length,
				lastRole: last?.role,
				lastText: messageText(last),
				tools: (body.tools ?? []).map((t) => t.function?.name ?? ""),
				authorization: req.headers.get("authorization") ?? "",
				meters,
				raw: (body.messages ?? []).map((message) => JSON.stringify(message)),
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
			const base = { id: "fake", object: "chat.completion.chunk", created: 0, model: body.model };
			const sse = (payload: unknown) => encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
			// `fake-afold` asks to compact with 100k of its 128k window filled, as an agent near the limit does: dev3's compact
			// guard lets that request run, while pi itself compacts only past 111.6k.
			const nearFull = body.model === "fake-afold" && (body.tools ?? []).length > 0 && messageText([...messages].reverse().find((m) => m.role === "user")).startsWith("afold-compact");
			// `fake-coordinator` reports what it was really sent, at 4 characters a token, so an edit shows only once it left the request.
			const sent = body.model === "fake-coordinator" ? Math.round(requests[requests.length - 1].raw.join("").length / 4) : null;
			const usage = (prompt: number) => (sent !== null ? { prompt_tokens: sent, completion_tokens: 5, total_tokens: sent + 5 } : nearFull ? { prompt_tokens: 100_000, completion_tokens: 5, total_tokens: 100_005 } : { prompt_tokens: prompt, completion_tokens: 5, total_tokens: prompt + 5 });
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
									id: `call_${c.name}_${messages.length}_${index}`,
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
				questionNote(m) === null &&
				!messageText(m).startsWith("[dev3 task watch]") &&
				(typeof m.content === "string" || !(m.content as { type: string }[]).some((c) => c.type === "image_url"));
			let promptIndex = -1;
			messages.forEach((m, i) => {
				if (isPrompt(m)) promptIndex = i;
			});
			const afterTool = messages.slice(promptIndex + 1).some((m) => m.role === "tool");
			const besideAsk = body.model === "fake-ask" ? besideQuestionRun(messages) : null;

			// Thinking first, as reasoning-capable endpoints stream it, then the answer's own parts.
			const reasoning = (...chunks: string[]) =>
				chunks.map((reasoning_content) => sse({ ...base, choices: [{ index: 0, delta: { role: "assistant", reasoning_content }, finish_reason: null }] }));
			let parts: Uint8Array[];
			if (body.model === "fake-bash" && options.bashReply) {
				const command = await options.bashReply(requests.length);
				parts = command === null ? text("finished without replay")
					: typeof command === "object" && !Array.isArray(command) ? toolCalls(command.calls)
					: toolCalls([command].flat().map(cmd => ({ name: "bash", args: { command: cmd } })));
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
				// A word naming its provider (`openai-codex/x`) is passed as is; a bare one is a fake model.
				const spawns = messageText(messages[promptIndex]).replace(/^.*?spawn\s*/s, "").split(/\s+/).filter(Boolean);
				parts = afterTool
					? text(`parent got: ${messages.slice(promptIndex + 1).filter((m) => m.role === "tool").map(messageText).join(" || ")}`)
					: toolCalls(
							spawns.map((spawn, index) => {
								const [named, thinkingLevel] = spawn.split("@");
								const [model, role] = named.split(":");
								return {
									name: "subagent",
									args: { task: `child task ${index}`, label: `child ${index}`, model: model.includes("/") ? model : `fake/${model}`, ...(role ? { role } : {}), ...(thinkingLevel ? { thinkingLevel } : {}) },
								};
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
							? toolCalls([{ name: "context_list", args: {} }])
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
			} else if (body.model === "fake-afold") {
				// Abort-then-fold (seq 3046): `afold-work <n>` runs one bash call; `afold-compact[ slowly]` asks to compact;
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
						: prompt.startsWith(RESUMED_PROMPT)
							? text("nothing is left to do")
							: work
								? tools.length === 0
									? toolCalls([{ name: "bash", args: { command: fakeTopicCommand(`afold-${work}`) } }])
									: text(`work ${work} done`)
								: prompt.startsWith("afold-compact")
									? tools.length === 0
										? toolCalls([{ name: "compact", args: { instructions: prompt.includes("slowly") ? FAKE_COMPACT_SLOW_INSTRUCTIONS : FAKE_COMPACT_INSTRUCTIONS } }])
										: text("compact requested")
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
			} else if (body.model === "gpt-6.10-luna") {
				if (messageText(last).includes("Additional focus: fail luna")) return new Response("Model unavailable", { status: 404 });
				parts = text(FAKE_COMPACT_SUMMARY);
			} else if (body.model === "fake-compact") {
				// H10b: calls `compact` twice (the second is refused), then answers; a summary request has no tools.
				const rounds = messages.slice(promptIndex + 1).filter((m) => m.role === "assistant").length;
				parts =
					(body.tools ?? []).length === 0
						? text(FAKE_COMPACT_SUMMARY)
						: messageText(messages[promptIndex]).startsWith(RESUMED_PROMPT)
							? text("nothing is left to do")
							: rounds < 2
							? toolCalls([{ name: "compact", args: { instructions: messageText(messages[promptIndex]).includes("slowly") ? FAKE_COMPACT_SLOW_INSTRUCTIONS : FAKE_COMPACT_INSTRUCTIONS } }])
							: text("done");
			} else if (body.model === "fake-resume") {
				// Reads a file in chunks, compacts with the next step, and once dev3 resumes it reads on from the line the
				// summary saved; a summary request (no tools) writes the next step it was asked to keep.
				const all = messages.map(messageText);
				const prompt = messageText(messages[promptIndex]);
				const rounds = messages.slice(promptIndex + 1).filter((m) => m.role === "assistant").length;
				const saved = all.find((t) => t.startsWith(SUMMARY_PREFIX))?.match(/read (\S+) from line (\d+)/);
				parts =
					(body.tools ?? []).length === 0
						? text(`## Next Steps\n1. ${all.join("\n").match(/Additional focus: ([^\n]*)/)?.[1] ?? "(none)"}`)
						: prompt.startsWith(RESUMED_PROMPT)
							? !saved
								? text("lost the next step")
								: rounds === 0
									? toolCalls([{ name: "read", args: { path: saved[1], offset: Number(saved[2]), limit: 2 } }])
									: text(`resumed ${saved[1]} at line ${saved[2]}`)
							: rounds === 0
								? toolCalls([{ name: "read", args: { path: FAKE_RESUME_FILE, offset: 1, limit: 2 } }])
								: rounds === 1
									? toolCalls([{ name: "compact", args: { instructions: FAKE_RESUME_INSTRUCTIONS } }])
									: text("compacting now");
			} else if (body.model === "fake-compact-ask" || body.model === "fake-compact-park") {
				// Asks to compact, then asks the user or parks a gated call: the turn ends waiting for them and must not resume (review 2709 W1).
				const rounds = messages.slice(promptIndex + 1).filter((m) => m.role === "assistant").length;
				parts =
					(body.tools ?? []).length === 0
						? text(FAKE_COMPACT_SUMMARY)
						: messageText(messages[promptIndex]).startsWith(RESUMED_PROMPT)
							? text("resumed past the question")
							: rounds === 0
								? toolCalls([{ name: "compact", args: { instructions: FAKE_COMPACT_INSTRUCTIONS } }])
								: body.model === "fake-compact-park"
									? toolCalls([{ name: "bash", args: { command: FAKE_PARK_COMMAND } }])
									: toolCalls([{ name: "ask_user", args: FAKE_ASK_QUESTION }]);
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
			} else if (body.model === "fake-ask-unknown" || body.model === "fake-ask-invalid") {
				// A sibling pi fails before any hook (an unknown tool, arguments that do not validate): the batch rule must still hold.
				const sibling = body.model === "fake-ask-unknown" ? { name: "read_file_that_does_not_exist", args: { path: "x" } } : { name: "bash", args: {} };
				const rounds = messages.slice(promptIndex + 1).filter((m) => m.role === "assistant").length;
				const answered = messages
					.slice(0, promptIndex)
					.some((m) => ((m as { tool_calls?: { function?: { name?: string } }[] }).tool_calls ?? []).some((call) => call.function?.name === "ask_user"));
				parts = answered
					? text(`You answered: ${messageText(messages[promptIndex])}`)
					: rounds === 0
						? toolCalls([{ name: "ask_user", args: FAKE_ASK_QUESTION }, sibling])
						: rounds === 1
							? toolCalls([{ name: "bash", args: { command: `echo acted-before-the-answer > ${FAKE_ASK_GHOST_FILE}` } }])
							: text("done");
			} else if (body.model === "fake-ask" && besideAsk) {
				// A run beside the waiting question: "ask again" tries a second question, and the reply says what dev3 told it.
				const { said, images, steers, toolText, rounds } = besideAsk;
				parts =
					said.includes("withdraw") && rounds === 0
						? toolCalls([{ name: "withdraw_question", args: { reason: FAKE_WITHDRAW_REASON } }])
						: said.includes("ask again") && rounds === 0
						? toolCalls([{ name: "ask_user", args: FAKE_ASK_SECOND_QUESTION }])
						: text([`Not the answer: ${said}`, images ? `with ${images} image(s)` : "", ...steers.map((steer) => `steer: ${steer}`), toolText ? `told: ${toolText}` : ""].filter(Boolean).join(" · "));
			} else if (body.model === "fake-ask" && questionNote(messages[promptIndex + 1]) === "dismissed") {
				// The user dismissed the question: what the model says shows it heard no answer, only the next message.
				parts = text(`No answer is coming; on to: ${messageText(messages[promptIndex])}`);
			} else if (body.model === "fake-ask") {
				// Asks once; the prompt after an answered question is the answer, which it echoes.
				const answered = messages
					.slice(0, promptIndex)
					.some((m) => ((m as { tool_calls?: { function?: { name?: string } }[] }).tool_calls ?? []).some((call) => call.function?.name === "ask_user"));
				parts = afterTool
					? text("still going after the question")
					: answered
						? text(`You answered: ${messageText(messages[promptIndex])}`)
						: toolCalls([
								{ name: "ask_user", args: FAKE_ASK_QUESTION },
								{ name: "bash", args: { command: FAKE_ASK_BLOCKED_COMMAND } },
							]);
			} else if (body.model === "fake-steer") {
				const said = messageText(messages[promptIndex]);
				parts = said.startsWith("steer:") || said.startsWith("after:") || said.startsWith(FAKE_STEER_AGENT_ENVELOPE)
					? text(`${said.startsWith("after:") ? "after" : "steered"}: ${said}`)
					: said.includes("ask me") && !afterTool
						? toolCalls([{ name: "ask_user", args: FAKE_ASK_QUESTION }])
						: afterTool || said.includes("final")
						? text("final answer")
						: toolCalls([{ name: "bash", args: { command: `sleep ${FAKE_STEER_TOOL_MS / 1000}; echo slept` } }]);
			} else if (body.model === "fake-think" && !afterTool) {
				parts = [...reasoning(...FAKE_THINKING), ...toolCalls([{ name: "bash", args: { command: FAKE_THINK_COMMAND } }])];
			} else if (body.model === "fake-markdown") {
				parts = text(...FAKE_MARKDOWN_REPLY);
			} else if (body.model === "fake-mcp") {
				// Calls every MCP `echo` tool it was offered once, then says what they answered (or which tools it saw).
				const offered = (body.tools ?? []).map((t) => t.function?.name ?? "");
				const echoes = offered.filter((name) => /^mcp__.+__echo$/.test(name));
				parts = afterTool
					? text(`mcp said: ${messages.slice(promptIndex + 1).filter((m) => m.role === "tool").map(messageText).join(" | ")}`)
					: echoes.length
						? toolCalls(echoes.map((name) => ({ name, args: { text: "ping" } })))
						: text(`no mcp tools; offered: ${offered.join(",")}`);
			} else if (afterTool || body.model === "fake-text" || body.model === "fake-vision" || body.model === "fake-slow" || body.model === "fake-reasoning") {
				parts = text(`done after ${messages.length} messages`);
			} else if (body.model === "fake-read-big") {
				// A summary request has no tools.
				parts = (body.tools ?? []).length === 0 ? text("Summary: the user is reading big.txt.") : toolCalls([{ name: "read", args: { path: FAKE_BIG_FILE } }]);
			} else if (body.model === "fake-ext") {
				parts = toolCalls([{ name: "contract_echo", args: { text: "hi" } }]);
			} else if (body.model === "fake-codemode") {
				parts = toolCalls([{ name: "codemode", args: { code: "return 6 * 7;" } }]);
			} else if (body.model === "fake-image") {
				parts = toolCalls([{ name: "read", args: { path: options.imagePath ?? "missing.png" } }]);
			} else if (body.model === "fake-abort-batch") {
				parts = afterTool
					? text(`parent got: ${messages.slice(promptIndex + 1).filter((m) => m.role === "tool").map(messageText).join(" || ")}`)
					: toolCalls([
							{ name: "bash", args: { command: FAKE_ABORT_LONG_COMMAND } },
							{ name: "subagent", args: { task: "run the slow child command", label: "slow child", model: "fake/fake-abort-child" } },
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
			// `afold-compact hold`: the reply after the compact call waits, so a stop lands before the compaction starts.
			const heldReply = body.model === "fake-afold" && (body.tools ?? []).length > 0 && afterTool && messageText(messages[promptIndex]).startsWith("afold-compact hold");
			const slowAside = besideAsk?.said.includes("slowly") === true;
			const delay = body.model === "fake-slow" || slowSummary || heldReply || slowAside ? (options.slowMs ?? FAKE_SLOW_MS) : steerFinal ? FAKE_STEER_FINAL_MS : 0;
			const gap = body.model === "fake-markdown" ? (options.markdownChunkMs ?? 0) : 0;
			const stream = new ReadableStream({
				async start(controller) {
					if (delay) await Bun.sleep(delay);
					try {
						if (options.streamBarrier) {
							controller.enqueue(text("streaming")[0]);
							await options.streamBarrier;
						}
						for (const part of parts) {
							controller.enqueue(part);
							if (gap) await Bun.sleep(gap);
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
		requests,
		stop: () => server.stop(true),
	};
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
