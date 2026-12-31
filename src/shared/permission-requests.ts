/**
 * A terminal agent's permission request, shown in a dev3 chat and answered there by the user's click. The agent's own
 * hook waits in dev3 and carries the answer back, so no key is ever typed. The card renders this view and nothing the
 * chat's model wrote. See decisions/2026/12/24/answer-permission-prompts-through-the-hook.md.
 */

/** dev3's own tool that shows the card. */
export const PERMISSION_TOOL = "show_permission_requests";
export const MAX_PERMISSIONS_PER_CARD = 10;

/**
 * How long a request whose terminal menu stays hidden meanwhile may wait for a click. Then the hook ends with no
 * answer and the menu appears in the terminal.
 */
export const HIDDEN_MENU_WAIT_MS = 10 * 60_000;
/** The limit the agent puts on dev3's hook, and the earlier moment dev3's hook leaves by itself. */
export const PERMISSION_HOOK_TIMEOUT_S = 24 * 60 * 60;
/** Codex hides its menu for as long as the hook runs, and reports a hook it had to stop as a failure. */
export const CODEX_PERMISSION_HOOK_TIMEOUT_S = HIDDEN_MENU_WAIT_MS / 1_000 + 60;
export const VISIBLE_MENU_WAIT_MS = PERMISSION_HOOK_TIMEOUT_S * 1_000 - 60_000;
/** How long the hook looks for dev3 after losing it while its menu is hidden, so a dead dev3 does not hide it for long. */
export const PERMISSION_RECONNECT_MS = 30_000;
/** The same beside a visible menu, where looking costs nothing: long enough for an update. */
export const VISIBLE_MENU_RECONNECT_MS = 10 * 60_000;
/** A larger request is not read in a card: it stays in the terminal. */
export const MAX_PERMISSION_INPUT_CHARS = 60_000;

/** The terminal agents whose permission hooks can wait for a click. */
export const PERMISSION_HARNESSES = { claude: "Claude Code", codex: "Codex" } as const;
export type PermissionHarness = keyof typeof PERMISSION_HARNESSES;

export type PermissionDecision = "allow" | "deny";
/** What dev3 tells the waiting hook. Released: say nothing, the terminal menu decides. */
export type PermissionReply = { decision: PermissionDecision } | { released: true };

export type PermissionAsk = "command" | "write" | "edit" | "read" | "fetch" | "tool";

/** Why the request is back in the terminal: nobody answered in time, or the user went there. */
export type PermissionMoveReason = "timeout" | "opened" | "other-hook";

export type PermissionOutcome =
	/** `ran`: the agent reported the call afterwards. */
	| { kind: "allowed"; ran?: true }
	| { kind: "denied" }
	| { kind: "answered-elsewhere" }
	| { kind: "moved"; reason: PermissionMoveReason }
	/** The agent withdrew it: declined in the terminal, stopped or restarted. */
	| { kind: "gone" };

export type PermissionState =
	/** `screen`: the menu as the terminal shows it now, or null when dev3 cannot read it. `until`: when it moves there. */
	| { kind: "open"; screen: string | null; until?: string }
	/** dev3 restarted and the hook may still find it. */
	| { kind: "reconnecting" }
	/** dev3 was closed too long, or crashed: what became of the request is not known. */
	| { kind: "lost" }
	| PermissionOutcome;

export interface PermissionItemView {
	id: string;
	task: { projectId: string; projectName: string; taskId: string; seq: number; variantIndex: number | null; title: string };
	agent: string;
	subagent: boolean;
	/** A denial ends the agent's turn. Codex only refuses the call and works on. */
	denyStops: boolean;
	since: string;
	ask: PermissionAsk;
	/** Everything the agent wants to run, in full. */
	body: string;
	/** The agent's own words for why. */
	reason: string | null;
	state: PermissionState;
	/** The task asks something else by now, and this one is settled. */
	hasNext?: true;
}

export interface PermissionCardView {
	id: string;
	items: PermissionItemView[];
}
