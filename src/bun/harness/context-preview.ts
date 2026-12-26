import { withoutTopicLine } from "../../shared/harness-answer-topics";

/** Only model-visible text and a small allowlist of tool metadata may enter a listing (including its details). */
export const PREVIEW_CHARS = 120;

export function clip(text: string, limit: number): string {
	if (text.length <= limit) return text;
	const head = Math.floor((limit - 3) * 0.6);
	return text.slice(0, head).replace(/[\uD800-\uDBFF]$/, "") + " … " + text.slice(head + 3 - limit).replace(/^[\uDC00-\uDFFF]/, "");
}

// Suppress the entire excerpt when a credential may span lines or the truncation boundary.
const sensitive = /password|passwd|passphrase|secret|authorization|--token\b|\.env\b|\.netrc\b|\.npmrc\b|id_(rsa|ed25519)|bearer\s|cookie["']?\s*[:=]|private[ _-]?key|api[ _-]?key|credentials?|token["']?\s*[:=]|(?:\bsk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|eyJ)[\w.-]{6}|:\/\/[^/\s]+@|data:[^\s,]*;base64/i;

function excerpt(text: string, limit: number): string {
	if (sensitive.test(text)) return "[redacted]";
	const sample = clip(text, limit * 4).replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
	return clip(sample, limit);
}

function summarize(text: string): string {
	const start = text.trimStart();
	if (start.startsWith("<dev3-board")) return "[board snapshot]";
	if (!/^<dev3-(ai|artifact)-message>/.test(start)) return text;
	const body = start.indexOf("<message>");
	const end = start.indexOf("</message>", body);
	if (body < 0 || end < 0) return "[incomplete dev3 message]";
	const header = start.slice(0, body);
	const sender = header.match(/<from-task>(.*?)<\/from-task>|<from-sender[^>]*>(.*?)<\/from-sender>/);
	const subject = header.match(/<(artifact-title|from-title)>(.*?)<\/\1>/);
	const title = header.match(/<subject>(.*?)<\/subject>/)?.[1] ?? subject?.[2];
	return [excerpt(sender?.[1] || sender?.[2] || "dev3", 36), title && excerpt(title, 64), start.slice(body + 9, end).trim()].filter(Boolean).join(" · ");
}

interface Part {
	type?: string;
	text?: unknown;
	name?: unknown;
	arguments?: unknown;
}

function parts(content: unknown): Part[] {
	return typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
}

function words(content: unknown, limit: number, own = false): string {
	const texts = parts(content).flatMap((part) => part?.type === "text" && typeof part.text === "string" ? [own ? withoutTopicLine(part.text) : part.text] : []);
	if (!texts.length) return "";
	if (texts.length === 1) return excerpt(summarize(texts[0]), limit);
	return clip([texts[0], texts[texts.length - 1]].map((text) => excerpt(summarize(text), limit)).join(texts.length > 2 ? " … " : " "), limit);
}

function toolName(name: unknown): string {
	return typeof name === "string" && /^[\w.-]{1,48}$/.test(name) && !sensitive.test(name) ? name : "tool";
}

function callPreview(call: Part): string {
	const name = toolName(call.name);
	const args = call.arguments as Record<string, unknown> | undefined;
	const hints: string[] = [];
	if (name === "bash" && typeof args?.command === "string") {
		const program = args.command.trimStart().match(/^[a-z][\w.-]{0,30}(?=\s|$)/)?.[0];
		if (program && !sensitive.test(program)) hints.push(`command=${program} …`);
	}
	if (["read", "write", "edit", "grep", "find", "ls"].includes(name) && typeof args?.path === "string") {
		hints.push(`path=${excerpt(args.path, 60)}`);
	}
	for (const key of ["offset", "limit", "timeout"]) {
		if (Number.isSafeInteger(args?.[key])) hints.push(`${key}=${args?.[key]}`);
	}
	return hints.length ? `${name}(${hints.join(", ")})` : name;
}

export function replyPreview(content: unknown): string {
	const calls = parts(content).filter((part) => part?.type === "toolCall");
	const said = words(content, PREVIEW_CHARS, true);
	if (!calls.length) return said || "[no visible text]";
	const tools = clip(calls.slice(0, 3).map(callPreview).join(", ") + (calls.length > 3 ? " …" : ""), 60);
	return [clip(said, PREVIEW_CHARS - tools.length - 9), `calls ${tools}`].filter(Boolean).join(" · ");
}

export function resultPreview(name: unknown, content: unknown, call?: Part): string {
	const tool = toolName(name);
	const label = call && call.name === name ? clip(callPreview(call), 60) : tool;
	if (tool === "context_read" || tool === "context_list") return `${label}: [context output omitted]`;
	const args = call?.arguments as Record<string, unknown> | undefined;
	if ([args?.path, args?.command].some((arg) => typeof arg === "string" && sensitive.test(arg))) return `${label}: [redacted]`;
	return `${label}: ${words(content, PREVIEW_CHARS - label.length - 2) || "[no visible text]"}`;
}

export function turnPreview(request: unknown, outcome: unknown): string {
	const answer = words(outcome, 60, true);
	const suffix = answer ? ` → ${answer}` : "";
	return (words(request, PREVIEW_CHARS - suffix.length) || "[no visible request]") + suffix;
}

export function blockPreview(label: string, body: string): string {
	return excerpt(`${label} · ${body}`, PREVIEW_CHARS);
}
