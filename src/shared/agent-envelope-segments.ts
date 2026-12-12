/**
 * Splits a prompt dev3 delivered into what a person reads: plain text, agent messages
 * (`wrapAgentMessage` / `wrapExternalSenderMessage`) and PR status notes (`wrapPrStatusMessage`).
 * Display only: the agent reads the same text, so a malformed envelope simply stays text.
 */

export type PromptSegment =
	| { kind: "text"; text: string }
	| {
			kind: "agent-message";
			/** `<seq:N>` or a task id; null for an external sender. */
			fromTask: string | null;
			fromTitle: string | null;
			fromRole: string | null;
			/** An external sender's label (`--as-sender`). */
			fromSender: string | null;
			subject: string | null;
			body: string;
	  }
	| { kind: "pr-status"; body: string };

const OPENERS = ["<dev3-ai-message>", "<dev3-pr-status>"] as const;

function unescapeXmlText(value: string): string {
	return value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function headerValue(lines: readonly string[], tag: string): string | null {
	const pattern = new RegExp(`^<${tag}(?:\\s[^>]*)?>([\\s\\S]*)</${tag}>$`);
	for (const line of lines) {
		const match = pattern.exec(line.trim());
		if (match) return unescapeXmlText(match[1]);
	}
	return null;
}

function agentMessage(inner: readonly string[]): PromptSegment | null {
	const open = inner.findIndex((line) => line.trim() === "<message>");
	let close = -1;
	for (let i = inner.length - 1; i > open && close < 0; i--) if (inner[i].trim() === "</message>") close = i;
	if (open < 0 || close <= open) return null;
	const header = inner.slice(0, open);
	return {
		kind: "agent-message",
		fromTask: headerValue(header, "from-task"),
		fromTitle: headerValue(header, "from-title"),
		fromRole: headerValue(header, "from-role"),
		fromSender: headerValue(header, "from-sender"),
		subject: headerValue(header, "subject"),
		body: inner.slice(open + 1, close).join("\n").trim(),
	};
}

export function promptSegments(text: string): PromptSegment[] {
	const lines = text.split("\n");
	const segments: PromptSegment[] = [];
	let plain: string[] = [];
	const flushPlain = () => {
		const joined = plain.join("\n").trim();
		if (joined) segments.push({ kind: "text", text: joined });
		plain = [];
	};
	for (let i = 0; i < lines.length; i++) {
		const opener = OPENERS.find((tag) => lines[i].trim() === tag);
		const closer = opener && `</${opener.slice(1)}`;
		const end = closer ? lines.findIndex((line, j) => j > i && line.trim() === closer) : -1;
		const inner = end > i ? lines.slice(i + 1, end) : null;
		const segment = inner && (opener === "<dev3-ai-message>" ? agentMessage(inner) : { kind: "pr-status" as const, body: inner.join("\n").trim() });
		if (!segment) {
			plain.push(lines[i]);
			continue;
		}
		flushPlain();
		segments.push(segment);
		i = end;
	}
	flushPlain();
	return segments;
}
