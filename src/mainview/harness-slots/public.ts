import type { ComponentType, ReactNode } from "react";
import type { Locale } from "../i18n";
import { ALL_LOCALES } from "../i18n/types";
import type { ButtonReplyResult } from "../../shared/extension-reply";
import type { HarnessTranscriptMessage } from "../../shared/harness-conversation";
import { OFFER_TOOL } from "../../shared/message-offers";
import { PERMISSION_TOOL } from "../../shared/permission-requests";
import type { CommandTitle } from "../commands/public";
import { INLINE_BLOCK_LANGUAGE } from "../harness/inline-blocks/language";

/**
 * The public contract of the dev3-conversation slots (extension API 1.3.0): what an extension registers into
 * `ctx.harnessMarkdownBlocks`, `ctx.harnessToolRenderers` and `ctx.harnessPanels`, and the plain data each
 * receives. Nothing here reaches the composer, approvals, `ask_user` answers, secret prompts or the account and
 * model pickers. Record: `decisions/2026/12/12/harness-ui-plugin-slots.md`.
 */

/**
 * What all three may do in their chat (API 1.5.0). `reply` sends only as the user presses something of the item, and as
 * the extension's words: `decisions/2026/12/29/extension-buttons-answer-the-agent.md`.
 */
export interface HarnessActions {
	/** Sends `text` to the agent. Call it in the handler of the click or key press itself. Never rejects. */
	readonly reply: (text: string) => Promise<ButtonReplyResult>;
	/** False while this chat takes nothing from an extension: disable the button. */
	readonly canReply: boolean;
	/** An address for a picture, sound or video in the task's worktree, or null for anything `<media>` would not show. */
	readonly mediaUrl: (path: string) => Promise<string | null>;
}

/** Where a renderer draws: the dev3 task whose conversation it is part of. */
export interface HarnessScope {
	readonly projectId: string;
	readonly taskId: string;
	readonly locale: Locale;
}

/** One fenced code block of an agent reply. */
export interface HarnessCodeBlock extends HarnessActions {
	readonly code: string;
	/** The fence's language, lower-case, as the reply wrote it. */
	readonly language: string;
	/** Everything after the language on the fence line, or null. */
	readonly meta: string | null;
	/** False while the reply is still streaming and the fence is not closed yet. */
	readonly complete: boolean;
	readonly scope: HarnessScope;
	/** The host's own reply renderer (links checked, images click-to-load), for Markdown inside your block. */
	readonly Markdown: ComponentType<{ body: string }>;
}

export interface HarnessMarkdownBlockDef {
	/** `<extension id>:<id>`, as declared in `contributes.harnessMarkdownBlocks`. */
	id: string;
	/** Fence languages it renders, e.g. `["csv", "tsv"]`. */
	languages: readonly string[];
	/** Lower runs first; ties keep registration order. */
	order?: number;
	/** Returns what to draw, or null to leave the block to the next renderer and finally the plain code block. */
	render: (block: HarnessCodeBlock) => ReactNode;
}

export type HarnessToolState = "running" | "done" | "failed" | "unfinished" | "not-run";

/** One tool call of the agent, frozen. */
export interface HarnessToolCall extends HarnessActions {
	readonly id: string;
	readonly name: string;
	readonly args: Readonly<Record<string, unknown>>;
	readonly state: HarnessToolState;
	/** The tool's result text once it ended (possibly cut for an old message), else null. */
	readonly output: string | null;
	readonly isError: boolean;
	/** The unified patch an edit made, when the tool reported one. */
	readonly patch: string | null;
	/** The live output tail while it runs, else null. */
	readonly tail: string | null;
	readonly scope: HarnessScope;
}

export interface HarnessToolRendererDef {
	/** `<extension id>:<id>`, as declared in `contributes.harnessToolRenderers`. */
	id: string;
	/** Tool names it renders, e.g. `["bash"]`. `ask_user`, `offer_task_message` and `show_permission_requests` are never offered: their cards take the user's word. */
	tools: readonly string[];
	order?: number;
	/** `next()` is the rest of the chain, ending at dev3's own card: wrap it, replace it, or return it as is. */
	render: (call: HarnessToolCall, next: () => ReactNode) => ReactNode;
}

/** What a panel shows: the stored conversation of its dev3 task, frozen. */
export interface HarnessPanelProps extends HarnessActions {
	readonly projectId: string;
	readonly taskId: string;
	readonly locale: Locale;
	readonly messages: readonly HarnessTranscriptMessage[];
	/** A turn is running now. */
	readonly running: boolean;
	/** Closes this panel's tab. */
	close(): void;
}

export interface HarnessPanelDef {
	/** `<extension id>:<id>`, as declared in `contributes.harnessPanels`. */
	id: string;
	/** The tab label; the palette offers "Open <title>". */
	title: CommandTitle;
	order?: number;
	/** Whether to offer the panel for this dev3 task at all; omitted means every dev3 task. */
	when?: (scope: { readonly projectId: string; readonly taskId: string; readonly locale: Locale }) => boolean;
	component: ComponentType<HarnessPanelProps>;
}

const LANGUAGE = /^[a-z0-9][a-z0-9+#._-]{0,31}$/;
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const MAX_NAMES = 32;
/** dev3's own inline UI block: the reply draws it, and no extension may take the language. */
export const RESERVED_LANGUAGES: ReadonlySet<string> = new Set([INLINE_BLOCK_LANGUAGE]);
/** The question card, the inline task button and the permission card take the user's own word: no extension may draw over them. */
export const NEVER_RENDERED_TOOLS: ReadonlySet<string> = new Set(["ask_user", OFFER_TOOL, PERMISSION_TOOL]);

function finiteOrder(id: unknown, order: unknown): number {
	if (order === undefined) return 0;
	if (typeof order !== "number" || !Number.isFinite(order)) throw new Error(`"${String(id)}" has an order that is not a number`);
	return order;
}

function names(id: unknown, field: string, value: unknown, pattern: RegExp, normalize: (name: string) => string): readonly string[] {
	if (!Array.isArray(value) || value.length === 0 || value.length > MAX_NAMES) throw new Error(`"${String(id)}" needs ${field}: a list of 1-${MAX_NAMES} names`);
	const list = value.map((name) => {
		if (typeof name !== "string" || !pattern.test(normalize(name.trim()))) throw new Error(`"${String(id)}" lists an invalid name in ${field}: ${JSON.stringify(name)}`);
		return normalize(name.trim());
	});
	return Object.freeze([...new Set(list)]);
}

function needsFunction(id: unknown, field: string, value: unknown): void {
	if (typeof value !== "function") throw new Error(`"${String(id)}" needs a ${field} function`);
}

/** Copies the public fields once, checked; the stored item never points back at the extension's object. */
export function toMarkdownBlockItem(def: HarnessMarkdownBlockDef): HarnessMarkdownBlockDef {
	const { id, languages, order, render } = (def ?? {}) as Partial<HarnessMarkdownBlockDef>;
	needsFunction(id, "render(block)", render);
	const list = names(id, "languages", languages, LANGUAGE, (name) => name.toLowerCase());
	const reserved = list.find((name) => RESERVED_LANGUAGES.has(name));
	if (reserved) throw new Error(`"${String(id)}" lists ${JSON.stringify(reserved)} in languages: dev3 renders that fence itself`);
	return Object.freeze({ id: id as string, languages: list, order: finiteOrder(id, order), render: render! });
}

export function toToolRendererItem(def: HarnessToolRendererDef): HarnessToolRendererDef {
	const { id, tools, order, render } = (def ?? {}) as Partial<HarnessToolRendererDef>;
	needsFunction(id, "render(call, next)", render);
	const list = names(id, "tools", tools, TOOL_NAME, (name) => name);
	const refused = list.find((name) => NEVER_RENDERED_TOOLS.has(name));
	if (refused) throw new Error(`"${String(id)}" may not render the ${refused} tool: its card takes the user's answer`);
	return Object.freeze({ id: id as string, tools: list, order: finiteOrder(id, order), render: render! });
}

const MAX_TITLE = 40;

function snapshotPanelTitle(id: unknown, value: unknown): CommandTitle {
	const fail = () => new Error(`"${String(id)}" needs a title: a string or { en, ... } of 1-${MAX_TITLE} chars`);
	const text = (raw: unknown): string => {
		if (typeof raw !== "string" || raw.trim().length === 0 || raw.length > MAX_TITLE) throw fail();
		return raw.trim();
	};
	if (typeof value === "string") return text(value);
	if (!value || typeof value !== "object" || Array.isArray(value)) throw fail();
	const copy: Partial<Record<Locale, string>> = {};
	for (const locale of ALL_LOCALES) {
		if (Object.prototype.hasOwnProperty.call(value, locale)) copy[locale] = text((value as Record<string, unknown>)[locale]);
	}
	if (copy.en === undefined) throw fail();
	return Object.freeze(copy as { en: string } & Partial<Record<Locale, string>>);
}

export function toPanelItem(def: HarnessPanelDef): HarnessPanelDef {
	const { id, title, order, when, component } = (def ?? {}) as Partial<HarnessPanelDef>;
	if (typeof component !== "function" && (typeof component !== "object" || component === null)) throw new Error(`"${String(id)}" needs a component`);
	if (when !== undefined) needsFunction(id, "when(scope)", when);
	return Object.freeze({ id: id as string, title: snapshotPanelTitle(id, title), order: finiteOrder(id, order), when, component: component! });
}

/** A deep-frozen copy: what an extension receives can never change the host's own state. */
export function frozenCopy<T>(value: T): T {
	return deepFreeze(structuredClone(value));
}

function deepFreeze<T>(value: T): T {
	if (value && typeof value === "object" && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
	}
	return value;
}
