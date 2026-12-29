/**
 * pi builds the branch of a chat and the context it projects from scratch on every read, twenty times a model call. In a
 * chat of months that is a walk over tens of thousands of entries each time. Here an opened session keeps both and adds
 * what was appended since; everything a new entry could change in earlier ones is built anew by pi's own function.
 * decisions/2026/12/25/session-path-kept-between-reads.md
 */
import type { SessionEntry, SessionProjection } from "@earendil-works/pi-coding-agent";

interface Pi {
	buildSessionProjection(entries: SessionEntry[], leafId?: string | null, byId?: Map<string, SessionEntry>): SessionProjection;
	sessionEntryToContextMessages(entry: SessionEntry): SessionProjection["messages"];
}

/** pi's session manager as this module needs it: the fields are not public. */
interface Session {
	leafId: string | null;
	fileEntries: unknown[];
	byId: Map<string, SessionEntry>;
	getBranch(fromId?: string): SessionEntry[];
	buildSessionProjection(): SessionProjection;
}

/** Records beside the conversation: the model is sent the same with and without them. */
export const ADDS_NOTHING: ReadonlySet<SessionEntry["type"]> = new Set<SessionEntry["type"]>(["custom", "usage", "label", "session_info"]);

/** Of these a new one adds itself to the end of the context and touches nothing before it. */
const ADDS_ITSELF = new Set<SessionEntry["type"]>(["message", "custom_message", "thinking_level_change", "model_change", ...ADDS_NOTHING]);

const forgetters = new WeakMap<object, () => void>();

/** For whoever puts another entry in the place of a stored one, under the same id. */
export function forgetSessionPath(manager: object): void {
	forgetters.get(manager)?.();
}

export function rememberSessionPath(pi: Pi, manager: object): void {
	const session = manager as Session;
	if (!Array.isArray(session.fileEntries) || !(session.byId instanceof Map) || !("leafId" in session)) throw new Error("This pi build cannot keep a chat's path between reads");
	const branchFrom = session.getBranch;
	let path: SessionEntry[] = [];
	let leaf: string | null = null;
	/** pi replaces this list when it switches to another session. */
	let of: unknown[] | null = null;
	let projected: { length: number; value: SessionProjection } | null = null;
	forgetters.set(manager, () => { of = null; });

	const current = (): SessionEntry[] => {
		if (of !== session.fileEntries) {
			of = session.fileEntries;
			path = [];
			leaf = null;
			projected = null;
		}
		if (leaf === session.leafId) return path;
		const added: SessionEntry[] = [];
		let entry = session.leafId ? session.byId.get(session.leafId) : undefined;
		while (entry && entry.id !== leaf) {
			added.push(entry);
			entry = entry.parentId ? session.byId.get(entry.parentId) : undefined;
		}
		if (!entry) {
			path = [];
			projected = null;
		}
		for (let at = added.length - 1; at >= 0; at--) path.push(added[at]);
		leaf = session.leafId;
		return path;
	};

	/** `path` as the index pi walks from the leaf up: the next entry asked for is always the one before. */
	const upwards = (): Map<string, SessionEntry> => {
		let at = path.length - 1;
		return { get: (id: string) => {
			if (id === leaf) at = path.length - 1;
			return path[at]?.id === id ? path[at--] : undefined;
		} } as Map<string, SessionEntry>;
	};

	const project = (): SessionProjection => {
		current();
		const from = projected?.length ?? 0;
		if (!projected || path.slice(from).some(({ type }) => !ADDS_ITSELF.has(type))) {
			projected = { length: path.length, value: pi.buildSessionProjection(path, leaf, upwards()) };
			return projected.value;
		}
		const { value } = projected;
		for (let at = from; at < path.length; at++) {
			const entry = path[at];
			const messages = pi.sessionEntryToContextMessages(entry);
			value.entries.push({ sourceEntry: entry, messages });
			value.messages.push(...messages);
			if (entry.type === "thinking_level_change") value.thinkingLevel = entry.thinkingLevel;
			else if (entry.type === "model_change") value.model = { provider: entry.provider, modelId: entry.modelId };
			else if (entry.type === "message" && entry.message.role === "assistant") value.model = { provider: entry.message.provider, modelId: entry.message.model };
		}
		projected.length = path.length;
		return value;
	};

	// Copies: pi and dev3 reverse a branch and append to the messages they were given.
	session.getBranch = (fromId) => (fromId === undefined ? current().slice() : branchFrom.call(session, fromId));
	session.buildSessionProjection = () => {
		const value = project();
		return { ...value, entries: value.entries.slice(), messages: value.messages.slice() };
	};
}

/**
 * Before each boundary pi copies the whole session to see the context with an extension's drafts in it, twice a step.
 * Without drafts that is the context the session has. With them the copy keeps its path too: pi walks it for every edit.
 */
export function previewInPlace(pi: Pi, agentSession: object): void {
	const session = agentSession as {
		sessionManager: object;
		_createBoundaryPreviewManager?: (drafts: readonly unknown[]) => object;
		_applyBoundaryDrafts?: (manager: object, drafts: readonly unknown[]) => unknown;
	};
	const copy = session._createBoundaryPreviewManager;
	if (typeof copy !== "function" || typeof session._applyBoundaryDrafts !== "function") throw new Error("This pi build previews a chat's context in another way");
	session._createBoundaryPreviewManager = (drafts) => {
		if (drafts.length === 0) return session.sessionManager;
		const preview = copy.call(session, []);
		rememberSessionPath(pi, preview);
		session._applyBoundaryDrafts?.(preview, drafts);
		return preview;
	};
}
