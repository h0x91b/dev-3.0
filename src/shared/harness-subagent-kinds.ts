/**
 * Subagents the user defines beside the built-in roles. A kind is one of those roles under the user's own name,
 * description and instructions: its access names the role, and that role's tools and checks apply unchanged.
 * See decisions/2026/12/24/own-subagent-kinds.md.
 */
import { type HarnessModelRef, type HarnessThinkingLevel, isHarnessThinkingLevel } from "./harness-conversation";
import { type HarnessSubagentRole, isSubagentRole } from "./harness-subagent-roles";
import { visibleApprovalText } from "./visible-text";

export const KIND_ACCESS_ROLE = { read: "scout", images: "vision", write: "worker" } as const satisfies Record<string, HarnessSubagentRole>;
export type SubagentKindAccess = keyof typeof KIND_ACCESS_ROLE;
export const KIND_ACCESS = Object.keys(KIND_ACCESS_ROLE) as SubagentKindAccess[];

export function isKindAccess(value: unknown): value is SubagentKindAccess {
	return typeof value === "string" && (KIND_ACCESS as string[]).includes(value);
}

/** Every kind costs the parent one line of its context, so the list stays short. */
export const MAX_SUBAGENT_KINDS = 20;
export const KIND_NAME_MIN = 2;
export const KIND_NAME_MAX = 32;
export const KIND_WHEN_MAX = 160;
export const KIND_INSTRUCTIONS_MAX = 20_000;
export const normalizeInstructions = (text: string): string => text.replace(/\r\n?/g, "\n").trim();

/** The kind's own model; without one it follows the role its access names. */
export interface SubagentKindChoice {
	model: HarnessModelRef;
	modelLabel?: string;
	/** Null: the model's default effort. */
	thinkingLevel: HarnessThinkingLevel | null;
}

/** What the user fills in. */
export interface SubagentKindInput {
	name: string;
	/** One sentence the parent reads to choose. */
	when: string;
	access: SubagentKindAccess;
	/** Told to the subagent before every task, never to its parent. */
	instructions: string;
	choice: SubagentKindChoice | null;
	/** Null: every project. */
	projectId: string | null;
}

export interface SubagentKind extends SubagentKindInput {
	/** Stays through a rename. */
	id: string;
	/** Grows with every save, so an edit of an older copy is noticed. */
	revision: number;
	updatedAt: string;
}

/** A definition a newer dev3 wrote with an access this one does not know: listed, never started. */
export interface UnknownSubagentKind {
	id: string;
	name: string;
}

export type SubagentKindList = { status: "ok"; kinds: SubagentKind[]; unknown: UnknownSubagentKind[] } | { status: "damaged" };

export type KindField = "name" | "when" | "access" | "instructions" | "choice";
export type KindProblemCode = "required" | "short" | "long" | "characters" | "built-in" | "taken" | "model-name" | "invalid";
export type KindProblems = Partial<Record<KindField, KindProblemCode>>;

export type KindSaved =
	| { ok: true; kind: SubagentKind }
	| { ok: false; reason: "damaged" | "full" | "gone" }
	/** Another window saved it since this copy was read. */
	| { ok: false; reason: "changed"; kind: SubagentKind }
	| { ok: false; reason: "problems"; problems: KindProblems };

/** "Test writer", "test-writer" and "TEST_WRITER" are one name: a person or a model may write any of them. */
export function kindNameKey(name: string): string {
	return name.normalize("NFKC").trim().toLowerCase().replace(/[\s_-]+/g, "-");
}

const NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]*$/u;
const oneLine = (value: unknown) => (typeof value === "string" ? value.normalize("NFC").replace(/\s+/g, " ").trim() : "");

function nameProblem(name: string, others: readonly string[], isModelName: (name: string) => boolean): KindProblemCode | null {
	if (!name) return "required";
	if (name.length < KIND_NAME_MIN) return "short";
	if (name.length > KIND_NAME_MAX) return "long";
	if (!NAME.test(name)) return "characters";
	const key = kindNameKey(name);
	// Reviewer was a valid user name before the built-in role (builtin:reviewer).
	if (isSubagentRole(key) && key !== "reviewer") return "built-in";
	if (others.some((other) => kindNameKey(other) === key)) return "taken";
	return isModelName(name) ? "model-name" : null;
}

export function parseKindChoice(value: unknown): SubagentKindChoice | null {
	const { model, modelLabel, thinkingLevel } = record(value);
	const { provider, id } = record(model);
	if (typeof provider !== "string" || !provider || provider.includes("/") || typeof id !== "string" || !id) return null;
	if (thinkingLevel !== null && thinkingLevel !== undefined && !isHarnessThinkingLevel(thinkingLevel)) return null;
	return { model: { provider, id }, ...(typeof modelLabel === "string" ? { modelLabel } : {}), thinkingLevel: isHarnessThinkingLevel(thinkingLevel) ? thinkingLevel : null };
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

export interface KindRules {
	/** The names of the other kinds. */
	others?: readonly string[];
	/** Whether a request for this name could mean a model: "start an opus" must have one meaning. */
	isModelName?: (name: string) => boolean;
	/** An agent wrote it: whatever the user could not see on the card is refused. */
	proposed?: boolean;
}

/** The input as it is stored, or what is wrong with each field. */
export function checkKindInput(value: unknown, { others = [], isModelName = () => false, proposed = false }: KindRules = {}): { ok: true; input: SubagentKindInput } | { ok: false; problems: KindProblems } {
	const raw = record(value);
	const problems: KindProblems = {};
	const name = oneLine(raw.name);
	const when = oneLine(raw.when);
	const instructions = typeof raw.instructions === "string" ? normalizeInstructions(raw.instructions) : "";
	const wrongName = nameProblem(name, others, isModelName);
	if (wrongName) problems.name = wrongName;
	if (!when) problems.when = "required";
	else if (when.length > KIND_WHEN_MAX) problems.when = "long";
	else if (visibleApprovalText(when) !== when) problems.when = "characters";
	if (!isKindAccess(raw.access)) problems.access = "invalid";
	if (instructions.length > KIND_INSTRUCTIONS_MAX) problems.instructions = "long";
	else if (proposed && visibleApprovalText(instructions) !== instructions) problems.instructions = "characters";
	const choice = raw.choice === null || raw.choice === undefined ? null : parseKindChoice(raw.choice);
	if (raw.choice && !choice) problems.choice = "invalid";
	if (Object.keys(problems).length || !isKindAccess(raw.access)) return { ok: false, problems };
	return { ok: true, input: { name, when, access: raw.access, instructions, choice, projectId: typeof raw.projectId === "string" && raw.projectId ? raw.projectId : null } };
}

export const isKnownKind = (kind: SubagentKind | UnknownSubagentKind | null): kind is SubagentKind => !!kind && "access" in kind;

/** One stored record; null when it is not one at all. */
export function parseStoredKind(value: unknown): SubagentKind | UnknownSubagentKind | null {
	const raw = record(value);
	const { id, name, when, access, instructions, revision, updatedAt, projectId } = raw;
	if (typeof id !== "string" || !id || typeof name !== "string" || !name) return null;
	const choice = raw.choice === null || raw.choice === undefined ? null : parseKindChoice(raw.choice);
	// A choice that cannot be read must not turn into "same as Scout": that is another model, maybe a paid one.
	if (!isKindAccess(access) || typeof when !== "string" || (raw.choice && !choice)) return { id, name };
	return {
		id, name, when, access, choice,
		instructions: typeof instructions === "string" ? instructions : "",
		projectId: typeof projectId === "string" ? projectId : null,
		revision: typeof revision === "number" ? revision : 0,
		updatedAt: typeof updatedAt === "string" ? updatedAt : "",
	};
}

export const kindsForProject = (kinds: readonly SubagentKind[], projectId: string): SubagentKind[] => kinds.filter((kind) => kind.projectId === null || kind.projectId === projectId);

/** The kind a request names, however it is cased or joined. A close name is never taken for it. */
export function findKind(kinds: readonly SubagentKind[], name: string): SubagentKind | null {
	const key = kindNameKey(name);
	return kinds.find((kind) => kindNameKey(kind.name) === key) ?? null;
}

const ACCESS_WORDS: Record<SubagentKindAccess, string> = {
	read: "read-only, runs no commands",
	images: "read-only, runs no commands, takes chat images",
	write: "changes files and runs commands, with your permissions",
};

/** What the parent is told of the user's kinds. Never their instructions, and nothing at all when there are none. */
export function kindListText(kinds: readonly SubagentKind[]): string | null {
	if (!kinds.length) return null;
	return [
		"[dev3] The user's own subagents, a standing list and not a request. Pass a name as the subagent tool's `role`. This list replaces any earlier one.",
		...kinds.map((kind) => `- ${kind.name} (${ACCESS_WORDS[kind.access]}): ${kind.when}`),
	].join("\n");
}

/** A kind an agent wrote for the user, as its card shows it. Nothing is saved until the user adds it. */
export interface SubagentKindProposal {
	id: string;
	at: string;
	input: SubagentKindInput;
}

/** Cards one chat may have waiting. */
export const MAX_KIND_PROPOSALS = 3;
/** How a refusal reaches the CLI, which gives it an exit code of its own. */
export const KIND_PROPOSAL_REFUSED_PREFIX = "subagent-proposal-refused: ";
