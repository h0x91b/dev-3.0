/**
 * Editing the newest user message (H8 item 8). pi's session moves to that message's parent and the edited text is
 * appended there, so nothing already written changes: the old message and its replies stay in the file on a branch
 * of their own, and every earlier request, meter line included, keeps its bytes (review 2662). Files the agent
 * changed stay changed: the edit rolls back the conversation, never the worktree.
 */
import { SUBAGENT_TOOL } from "./protocol";

type AgentSession = Awaited<ReturnType<(typeof import("./pi-entry"))["createAgentSession"]>>["session"];

/** The custom entry an edit leaves just before the edited message: names the message it replaced. */
export const EDIT_ENTRY_TYPE = "dev3-edit";
/** Written under the old leaf when an edit never reached the session: that branch is the conversation again. */
export const EDIT_UNDONE_ENTRY_TYPE = "dev3-edit-undone";
/** pi `usage` entries carrying what the replaced branch spent, so `/usage` and the meter still count it. */
export const EDIT_USAGE_KIND = "dev3-edit";
/** The kind of the entries that keep a finished subagent's spend in its parent's session, beside its result. */
export const SUBAGENT_USAGE_KIND = "dev3-subagent";
/** The provider a subagent's API-key spend is carried under: no sign-in has that name, so it always counts as billed. */
export const API_KEY_SPEND_PROVIDER = "dev3:api-key";
/** The same for one on a subscription: its tokens count, its cost is never a bill. */
export const SUBSCRIPTION_SPEND_PROVIDER = "dev3:subscription";

interface Usage {
	input?: unknown;
	output?: unknown;
	cacheRead?: unknown;
	cacheWrite?: unknown;
	cacheWrite1h?: unknown;
	totalTokens?: unknown;
	/** `{total}` on a reply; a plain number on a subagent's run. */
	cost?: unknown;
}

/** The fields of pi's session entries an edit reads. */
export interface EditBranchEntry {
	type: string;
	id: string;
	message?: { role?: string; provider?: string; model?: string; usage?: Usage; toolName?: string; details?: unknown };
	usage?: Usage;
	provider?: string;
	model?: string;
}

/** pi's `Usage` shape, as `appendUsage` stores it. */
export interface CarriedUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cacheWrite1h?: number;
	totalTokens: number;
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
}

export interface CarriedSpend {
	provider: string;
	model: string;
	usage: CarriedUsage;
}

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
const costOf = (cost: unknown): number => (typeof cost === "number" ? count(cost) : cost && typeof cost === "object" ? count((cost as { total?: unknown }).total) : 0);

/** Why `entryId` cannot be edited on this branch, or null when it can. */
export function editRefusal(branch: readonly EditBranchEntry[], entryId: string): string | null {
	const index = branch.findIndex((entry) => entry.id === entryId);
	if (index < 0) return "That message is no longer in the conversation";
	const target = branch[index];
	if (target.type !== "message" || target.message?.role !== "user") return "Only a user message can be edited";
	for (const later of branch.slice(index + 1)) {
		if (later.type === "message" && later.message?.role === "user") return "Only the newest message can be edited";
		if (later.type === "compaction") return "A message before a compaction cannot be edited";
	}
	return null;
}

/**
 * What the branch spent from `from` on, per provider and model, by the rules `/usage` reads it with: a tool's or a
 * summary's spend goes to the reply before it, a subagent's follows its own `billing`, and one on a subscription or
 * without prices keeps its tokens and no cost.
 */
export function editedAwaySpend(branch: readonly EditBranchEntry[], from: number): CarriedSpend[] {
	const buckets = new Map<string, CarriedSpend>();
	const add = (provider: string, model: string, usage: Usage, priced = true) => {
		const key = `${provider}\u0000${model}`;
		const bucket = buckets.get(key) ?? { provider, model, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
		const tokens = { input: count(usage.input), output: count(usage.output), cacheRead: count(usage.cacheRead), cacheWrite: count(usage.cacheWrite) };
		bucket.usage.input += tokens.input;
		bucket.usage.output += tokens.output;
		bucket.usage.cacheRead += tokens.cacheRead;
		bucket.usage.cacheWrite += tokens.cacheWrite;
		const hour = count(usage.cacheWrite1h);
		if (hour) bucket.usage.cacheWrite1h = (bucket.usage.cacheWrite1h ?? 0) + hour;
		bucket.usage.totalTokens += count(usage.totalTokens) || tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
		if (priced) bucket.usage.cost.total += costOf(usage.cost);
		buckets.set(key, bucket);
	};
	let reply = { provider: "", model: "" };
	branch.forEach((entry, index) => {
		const message = entry.message;
		if (entry.type === "message" && message?.role === "assistant") {
			reply = { provider: message.provider ?? "", model: message.model ?? "" };
			if (index >= from && message.usage) add(reply.provider, reply.model, message.usage);
			return;
		}
		if (index < from) return;
		if (entry.type === "usage" && entry.usage) add(entry.provider ?? reply.provider, entry.model ?? reply.model, entry.usage);
		else if ((entry.type === "compaction" || entry.type === "branch_summary") && entry.usage) add(reply.provider, reply.model, entry.usage);
		else if (entry.type === "message" && message?.role === "toolResult") {
			if (message.usage) add(reply.provider, reply.model, message.usage);
			const child = message.toolName === SUBAGENT_TOOL ? (message.details as { usage?: Usage & { priced?: unknown; billing?: unknown } } | undefined)?.usage : undefined;
			if (!child) return;
			if (child.billing === "subscription" || child.priced === false) add(reply.provider, reply.model, child, false);
			else if (child.billing === "api") add(API_KEY_SPEND_PROVIDER, "subagent", child);
			else add(reply.provider, reply.model, child);
		}
	});
	return [...buckets.values()].filter((spend) => spend.usage.totalTokens > 0 || spend.usage.cost.total > 0);
}

/**
 * Moves the session to the parent of the newest user message `entryId` and writes what the replaced branch spent, then
 * the edit marker, there; the prompt that follows becomes the marker's child. Returns why it refused, or the marker's id
 * and the leaf it left, so an edit that never lands can make that branch active again ({@link undoUnsentEdit}).
 */
export async function branchForEdit(session: AgentSession, entryId: string): Promise<{ refused: string } | { markerId: string; previousLeaf: string }> {
	const manager = session.sessionManager;
	const branch = manager.getBranch() as unknown as EditBranchEntry[];
	const refused = editRefusal(branch, entryId);
	if (refused) return { refused };
	const previousLeaf = manager.getLeafId();
	if (!previousLeaf) return { refused: "That message is no longer in the conversation" };
	const carried = editedAwaySpend(branch, branch.findIndex((entry) => entry.id === entryId));
	// No summary: a summary is a model call, and the user asked only to change their message.
	const moved = await session.navigateTree(entryId, { summarize: false });
	if (moved.cancelled) return { refused: "An extension kept the conversation from branching" };
	for (const spend of carried) manager.appendUsage(EDIT_USAGE_KIND, spend.provider, spend.model, spend.usage as never);
	return { markerId: manager.appendCustomEntry(EDIT_ENTRY_TYPE, { replaces: entryId }), previousLeaf };
}

/**
 * Whether the edited message reached the session: a user message after the marker on the active branch. pi may write a
 * model or thinking-level change between the two (review 2683 W2), so "the leaf is still the marker" is not the test.
 */
export function editLanded(branch: readonly EditBranchEntry[], markerId: string): boolean {
	const at = branch.findIndex((entry) => entry.id === markerId);
	return at >= 0 && branch.slice(at + 1).some((entry) => entry.type === "message" && entry.message?.role === "user");
}

/**
 * An edit that never landed (pi's preflight threw, the turn was stopped, an extension took the text) must not hide the
 * message it meant to replace (review 2683 W1). Append-only: the old leaf becomes active again under an undone marker,
 * and the carried spend stays on the abandoned edit branch, where nothing reads it.
 */
export function undoUnsentEdit(session: AgentSession, edit: { markerId: string; previousLeaf: string }): boolean {
	const manager = session.sessionManager;
	if (editLanded(manager.getBranch() as unknown as EditBranchEntry[], edit.markerId)) return false;
	manager.branch(edit.previousLeaf);
	manager.appendCustomEntry(EDIT_UNDONE_ENTRY_TYPE, { marker: edit.markerId });
	return true;
}
