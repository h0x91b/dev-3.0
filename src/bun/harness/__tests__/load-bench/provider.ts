/**
 * The bench's fake model, in a process of its own so its memory and CPU never land in dev3's. OpenAI-compatible and
 * scripted by the marks in `workload.ts`; it tells its parent when each request came and when each answer ended.
 */
import { watchLoop } from "./machine";
import { answerText, markText, type RequestState, readRequest, seeded, turnFails, type Workload } from "./workload";

export interface ModelCall {
	id: string;
	child: boolean;
	chat: number;
	turn: number;
	step: number;
	/** The turn was already answered: a subagent's result woke the chat. */
	woken: boolean;
	received: number;
	/** When this turn's previous answer ended, and what its tools say of themselves. */
	previousEnd: number | null;
	tools: { start: number; end: number } | null;
	bytes: number;
}
export type ProviderMessage = { type: "port"; port: number } | { type: "calls"; calls: ModelCall[]; ended: { id: string; at: number; final: boolean }[]; lateMs: number; unknown: number; /** Most requests open at once since the last message. */ openMost: number };

if (import.meta.main) {
	const load = JSON.parse(process.argv[2]) as Workload;
	const tool = process.argv[3];
	const send = (message: ProviderMessage) => process.send?.(message);
	const encoder = new TextEncoder();
	const ends = new Map<string, number>();
	const answered = new Set<string>();
	let calls: ModelCall[] = [];
	let ended: { id: string; at: number; final: boolean }[] = [];
	let unknown = 0;
	let open = 0;
	let openMost = 0;

	const toolCalls = ({ mark, step }: RequestState): { name: string; arguments: object }[] => {
		const command = (n: number) => ({ name: "bash", arguments: { command: `perl ${tool} ${Math.round(load.toolMs * (0.5 + seeded(mark.chat, mark.turn, step, n)))} ${n === 0 ? 8_000 : 2_000}` } });
		const batch = step % 2 === 0 ? [command(0), command(1), command(2), { name: "read", arguments: { path: `src/module-${step % 4}.ts` } }] : [command(0)];
		if (step > 0 || !mark.subagents) return batch;
		const children = Array.from({ length: mark.subagents }, (_, childIndex) => ({
			name: "subagent", arguments: { task: `Look into part ${childIndex}. ${markText({ chat: mark.chat, turn: mark.turn, steps: 2, subagents: 0, childIndex })}`, label: `part ${childIndex}`, role: "worker" },
		}));
		return [...batch, ...children];
	};

	const server = Bun.serve({
		port: 0, hostname: "127.0.0.1", idleTimeout: 0,
		async fetch(request) {
			const received = Date.now();
			if (!request.url.endsWith("/chat/completions")) return new Response("not here", { status: 404 });
			const body = await request.text();
			const state = readRequest(body);
			if (!state) {
				unknown++;
				return new Response("no bench mark in this request", { status: 400 });
			}
			const { mark, step } = state;
			const woken = answered.has(mark.id);
			calls.push({ id: mark.id, child: mark.child, chat: mark.chat, turn: mark.turn, step, woken, received, previousEnd: ends.get(mark.id) ?? null, tools: state.tools, bytes: body.length });
			const final = step >= mark.steps;
			if (final && !mark.child && turnFails(load, mark.chat, mark.turn)) return Response.json({ error: { message: "The bench refuses this request.", type: "invalid_request_error" } }, { status: 400 });
			const chunk = (delta: object, rest: object = {}) => encoder.encode(`data: ${JSON.stringify({ id: "bench", object: "chat.completion.chunk", created: 0, model: "bench", choices: [{ index: 0, delta, ...rest }], ...("finish_reason" in rest ? { usage: { prompt_tokens: Math.ceil(body.length / 4), completion_tokens: load.chunks * 8, total_tokens: Math.ceil(body.length / 4) + load.chunks * 8 } } : {}) })}\n\n`);
			return new Response(new ReadableStream({
				async start(stream) {
					openMost = Math.max(openMost, ++open);
					try {
						await Bun.sleep(load.firstTokenMs * (0.5 + seeded(mark.chat, mark.turn, step)));
						for (let index = 0; index < load.chunks; index++) {
							stream.enqueue(chunk({ role: "assistant", content: `Streamed piece ${index} of a synthetic reply. ` }));
							await Bun.sleep(load.chunkMs);
						}
						if (final) stream.enqueue(chunk({ content: answerText(mark.id) }));
						else stream.enqueue(chunk({ tool_calls: toolCalls(state).map((call, index) => ({ index, id: `call_${mark.id.replaceAll(".", "_")}_${step}_${index}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) }));
						stream.enqueue(chunk({}, { finish_reason: final ? "stop" : "tool_calls" }));
						stream.enqueue(encoder.encode("data: [DONE]\n\n"));
						stream.close();
						const at = Date.now();
						ends.set(mark.id, at);
						if (final) answered.add(mark.id);
						ended.push({ id: mark.id, at, final });
					} catch {
						// The caller went away in the middle: its turn is reported by the host.
					} finally {
						open--;
					}
				},
			}), { headers: { "content-type": "text/event-stream" } });
		},
	});
	const late = watchLoop(Number.POSITIVE_INFINITY, () => {});
	setInterval(() => {
		send({ type: "calls", calls, ended, lateMs: Math.round(late()), unknown, openMost });
		openMost = open;
		calls = [];
		ended = [];
	}, 500);
	process.on("disconnect", () => process.exit(0));
	send({ type: "port", port: server.port! });
}
