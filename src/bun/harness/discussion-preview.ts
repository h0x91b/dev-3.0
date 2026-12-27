/**
 * The agent's answer in a discussion while it is still being written: the text of an unfinished `reply_in_discussion`
 * call, read out of its partial arguments. It is only ever shown. The ledger holds an answer once the host accepted the
 * call (`onDiscussion`), and whatever else ends the call takes the preview away.
 * decisions/2026/12/27/discussion-answers-stream-as-previews.md
 */
import { StreamingJsonParser } from "@earendil-works/pi-ai/utils/streaming-json";
import { TopicLineFilter } from "../../shared/harness-answer-topics";
import { DISCUSSION_TOOL, type HarnessDiscussionPreview, MAX_DISCUSSION_TEXT_CHARS } from "../../shared/harness-discussions";

type PreviewPush =
	| ({ kind: "discussion-preview"; from: number } & HarnessDiscussionPreview)
	| { kind: "discussion-preview-dropped"; toolCallIds: string[] };

interface Call {
	toolCallId: string;
	json: StreamingJsonParser;
	/** The id as written so far, and the one last looked up. */
	id: string;
	asked?: string;
	/** Where the text goes: set only once the whole id names a thread the agent may answer. */
	discussionId: string | null;
	text: string;
	topicLine: TopicLineFilter;
	sent: string;
}

interface PreviewDeps {
	/** The thread an answer to `id` would be accepted for now, or null. Reads the ledger. */
	threadOf: (id: string) => string | null;
	push: (event: PreviewPush) => void;
	flushMs: number;
}

export class DiscussionPreviews {
	/** Every call not settled yet, by its id. */
	private readonly calls = new Map<string, Call>();
	/** Those of the message being written, by their place in it. */
	private readonly writing = new Map<number, Call>();
	private timer: ReturnType<typeof setTimeout> | null = null;
	private closed = false;

	constructor(private readonly deps: PreviewDeps) {}

	/** A `message_update` of the run. */
	update(event: unknown): void {
		const { type, contentIndex, delta, toolCall } = (event ?? {}) as { type?: string; contentIndex?: unknown; delta?: unknown; toolCall?: { id?: unknown; name?: unknown } };
		if (this.closed || typeof contentIndex !== "number") return;
		if (type === "toolcall_start") {
			if (toolCall?.name !== DISCUSSION_TOOL || typeof toolCall.id !== "string" || !toolCall.id) return;
			const call: Call = { toolCallId: toolCall.id, json: new StreamingJsonParser(), id: "", discussionId: null, text: "", topicLine: new TopicLineFilter(), sent: "" };
			this.calls.set(call.toolCallId, call);
			this.writing.set(contentIndex, call);
		} else if (type === "toolcall_delta" && typeof delta === "string") {
			const call = this.writing.get(contentIndex);
			if (!call) return;
			this.read(call, delta);
			this.timer ??= setTimeout(() => this.flush(), this.deps.flushMs);
		}
	}

	private read(call: Call, delta: string): void {
		for (const change of call.json.append(delta)) {
			const [key] = change.path;
			if (change.path.length !== 1 || (key !== "discussionId" && key !== "text")) continue;
			const added = change.kind === "append" ? change.text : typeof change.value === "string" ? change.value : "";
			if (key === "discussionId") call.id = change.kind === "set" ? added : call.id + added;
			else {
				// The same key twice: the last one counts.
				if (change.kind === "set") Object.assign(call, { text: "", topicLine: new TopicLineFilter() });
				const shown = call.topicLine.add(added);
				call.text += call.text ? shown : shown.trimStart();
			}
		}
	}

	/** Sends what was written since the last time. Text whose thread is not known yet waits: it is never shown in a guessed one. */
	flush(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		for (const call of this.writing.values()) {
			if (!call.text) continue;
			if (call.asked !== call.id) {
				call.asked = call.id;
				call.discussionId = this.deps.threadOf(call.id);
			}
			// Half of a surrogate pair waits for the other one.
			const text = call.text.slice(0, MAX_DISCUSSION_TEXT_CHARS).replace(/[\uD800-\uDBFF]$/, "");
			if (!call.discussionId || text === call.sent) continue;
			const from = text.startsWith(call.sent) ? call.sent.length : 0;
			call.sent = text;
			this.deps.push({ kind: "discussion-preview", toolCallId: call.toolCallId, discussionId: call.discussionId, from, text: text.slice(from) });
		}
	}

	/** The message the calls stand in is over: `whole`, or cut short by an error or a stop, and then none of them runs. */
	messageEnded(whole: boolean): void {
		if (whole) this.flush();
		const cut = whole ? [] : [...this.writing.values()].map((call) => call.toolCallId);
		this.writing.clear();
		this.drop(cut);
	}

	/** A new message begins: a call still here was never run. */
	messageStarted(): void {
		this.writing.clear();
		this.drop([...this.calls.keys()]);
	}

	/** The call was accepted: its answer is in the ledger, and the thread shows that one in the preview's place. */
	accepted(toolCallId: string): void {
		this.calls.delete(toolCallId);
	}

	/** The call ended; one that was not accepted answered nothing. */
	callEnded(toolCallId: string): void {
		this.drop([toolCallId]);
	}

	private drop(toolCallIds: string[]): void {
		const shown = toolCallIds.filter((id) => this.calls.get(id)?.sent);
		for (const id of toolCallIds) this.calls.delete(id);
		if (shown.length && !this.closed) this.deps.push({ kind: "discussion-preview-dropped", toolCallIds: shown });
	}

	/** What the pushes so far showed, for a view that opens now. */
	shown(): HarnessDiscussionPreview[] {
		return [...this.calls.values()].flatMap(({ toolCallId, discussionId, sent }) => (discussionId && sent ? [{ toolCallId, discussionId, text: sent }] : []));
	}

	/** The turn is over: its end takes every preview off the screen. */
	close(): void {
		this.closed = true;
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		this.calls.clear();
		this.writing.clear();
	}
}
