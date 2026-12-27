/**
 * What a coordinator may settle without asking the user: four switches, for all boards and, where the user says so, a
 * board's own four. Only the user's press changes one.
 * decisions/2026/12/27/human-attention-is-the-scarcest-resource.md
 */
export const DECISION_KINDS = ["details", "course", "look", "behaviour"] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

export const DEFAULT_DECISION_KINDS: readonly DecisionKind[] = ["details", "course"];

/** The kinds in `value`, in their fixed order; null when it is not a list. An unknown one gives nothing. */
export function parseDecisionKinds(value: unknown): DecisionKind[] | null {
	return Array.isArray(value) ? DECISION_KINDS.filter((kind) => value.includes(kind)) : null;
}

/** What is in force on one board. */
export interface AutonomyInForce {
	/** Switched on. */
	kinds: DecisionKind[];
	/** The board has its own four, instead of those of all boards. */
	board: boolean;
}

export interface CoordinatorAutonomy {
	all: DecisionKind[];
	/** Boards with their own four, by project id. */
	boards: Record<string, DecisionKind[]>;
}

export const autonomyOn = (autonomy: CoordinatorAutonomy, projectId: string): AutonomyInForce =>
	autonomy.boards[projectId] ? { kinds: autonomy.boards[projectId], board: true } : { kinds: autonomy.all, board: false };

/** For the screens: each board by its name. */
export interface CoordinatorAutonomyView {
	all: DecisionKind[];
	boards: { projectId: string; name: string; kinds: DecisionKind[] }[];
}

const MEANING: Record<DecisionKind, string> = {
	details: "names, structure and tests inside the work; nobody who uses the product would notice",
	course: "the order of the work, splitting or joining tasks, what to finish now and what to leave for later",
	look: "wording, colours and placement of what people see",
	behaviour: "how a feature works for the person who uses it, indirect effects included",
};

/** A coordinator's system text: what the user lets it settle on this board. Changed only when they change a switch. */
export function autonomyRules(kinds: readonly DecisionKind[]): string {
	return `== WHAT YOU DECIDE YOURSELF ==
The user's switches for this board. Only they change them; silence and past answers never do.
${DECISION_KINDS.map((kind) => `- ${kind}: ${kinds.includes(kind) ? "YOU DECIDE" : "ASK"} (${MEANING[kind]})`).join("\n")}
${kinds.length ? "A matter is yours only when it is easy to undo and every kind it touches says YOU DECIDE. In doubt, ask. Settle it, tell the task, and call report_decision at once. A question dev3 brings you from a task takes answer_task_question alone." : "Ask the user everything they would want to decide."}
Always the user's, whatever the switches say, unless they gave their explicit word: money, deleting data, releases, merging other people's PRs, security and access, a task's priority or type, anything hard to undo. The switches grant no push, merge or publication.`;
}
