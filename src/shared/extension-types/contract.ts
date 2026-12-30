/**
 * Types of the dev3 extension API 1.5.0, printed by `dev3 extension types`. They describe what an
 * extension may use, and nothing else: a field that is not here is internal and may change at any time.
 *
 * Save it as `dev3-extension.d.ts`; plain JavaScript uses it in JSDoc: `@type {import("./dev3-extension").ExtensionPlugin}`.
 * Conversation slots need engines.dev3 "^1.3.0", commands "^1.2.0", an agent part "^1.4.0", `reply` and `mediaUrl` "^1.5.0".
 */

/** Anything React can draw. Not React's own type, so this file needs no other package. */
export type Drawable = any;
export type Component<Props> = (props: Props) => Drawable;
/** A component dev3 hands you: draw it with `createElement`, never call it. */
export type HostComponent<Props> = Component<Props> | (new (props: Props) => any);

/** The default export of `index.js`: this object, or a function `(ctx) => void`. */
export interface ExtensionPlugin {
	name?: string;
	/** Services to wait for. With `board` in it the plugin runs only while a board is on screen. */
	inject?: ReadonlyArray<"board" | "boardViews" | "commands" | "harnessMarkdownBlocks" | "harnessToolRenderers" | "harnessPanels">;
	apply(ctx: ExtensionContext): void;
}

/** Everything registered here is undone when the plugin stops. An id is always `<extension id>:<id from the manifest>`. */
export interface ExtensionContext {
	readonly board: Board;
	readonly boardViews: Slot<BoardView>;
	readonly commands: Slot<Command>;
	readonly harnessMarkdownBlocks: Slot<MarkdownBlockRenderer>;
	readonly harnessToolRenderers: Slot<ToolRenderer>;
	readonly harnessPanels: Slot<ConversationPanel>;
	/** Returns the function that stops listening. */
	on(event: "board/changed", listener: () => void): () => void;
}

export interface Slot<Item> {
	register(item: Item): () => void;
}

export type Locale = "en" | "ru" | "es" | "pt-BR";
/** One string, or one per locale with `en` as the fallback. */
export type Title = string | ({ en: string } & Partial<Record<Locale, string>>);

// ── Board views ──────────────────────────────────────────────────────────────

export interface BoardView {
	id: string;
	label: string;
	component: Component<{ ctx: any }>;
	/** False: a phone-width board shows Kanban instead. */
	supportsNarrow: boolean;
	/** The content of the board's "View options" popover. */
	Options?: Component<{ ctx: any }>;
	icon?: Component<{}> | string;
	order?: number;
}

export type TaskStatus = "todo" | "in-progress" | "user-questions" | "review-by-ai" | "review-by-user" | "review-by-colleague" | "completed" | "cancelled";
export type TaskPriority = "P0" | "P1" | "P2" | "P3" | "P4";

export interface Task {
	readonly id: string;
	/** The number on the card, unique within its project. */
	readonly seq: number;
	readonly projectId: string;
	readonly title: string;
	/** The user's own title; show it instead of `title` when it is set. */
	readonly customTitle?: string | null;
	readonly description: string;
	readonly status: TaskStatus;
	/** Absent means P3. */
	readonly priority?: TaskPriority;
	readonly labelIds?: string[];
	readonly customColumnId?: string | null;
	readonly epicId?: string | null;
	readonly prNumber?: number | null;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface Label {
	readonly id: string;
	readonly name: string;
	/** Hex. */
	readonly color: string;
}

export interface Project {
	readonly id: string;
	readonly name: string;
}

export interface Epic {
	readonly id: string;
	readonly name: string;
	readonly color: string;
	readonly archived: boolean;
}

export interface CodingAgent {
	readonly id: string;
	readonly name: string;
}

export type BoardColumn =
	| { readonly type: "builtin"; readonly status: TaskStatus }
	| { readonly type: "custom"; readonly col: { readonly id: string; readonly name: string; readonly color: string } };

/** The board on screen. Read it while rendering and never keep its arrays: every change makes new ones. */
export interface Board {
	readonly scope: { readonly kind: "project" | "space"; readonly id: string; readonly projectIds: readonly string[] };
	readonly formFactor: "wide" | "narrow";
	readonly query: string;
	setQuery(query: string): void;

	/** What the board shows now: its scope, the Active | All switch and the search applied. */
	tasks(): readonly Task[];
	/** The whole board, unfiltered; combine it with `matches(task, query)` to reach finished tasks. */
	scopeTasks(): readonly Task[];
	visibility(): "active" | "all";
	matches(task: Task, query: string): boolean;
	/** `includeOccupied` adds a lane the project hides that still holds a card. */
	columns(opts?: { includeOccupied?: boolean }): readonly BoardColumn[];
	labels(): readonly Label[];
	agents(): readonly CodingAgent[];
	projects(): readonly Project[];
	epics(): readonly Epic[];
	preferences(): { readonly taskSortOrder: "oldest-first" | "newest-first"; readonly tipsDisabled: boolean };
	/** Any task by id, on any board. `null`: not known yet. `"deleted"`: it is gone. */
	lineageNode(id: string): LineageNode | "deleted" | null;

	/** dev3's own task card. */
	readonly TaskCard: HostComponent<TaskCardProps>;

	/** Your view's own saved state, one per board and per form factor. */
	layout<T>(viewId: string): T | undefined;
	setLayout<T>(viewId: string, layout: T): void;

	openTask(id: string): void;
	openContextMenu(id: string, at: { x: number; y: number }): void;
	moveTask(id: string, to: { status?: TaskStatus; customColumnId?: string }, opts?: { onMovingChange?(moving: boolean): void }): Promise<void>;
	setPriority(id: string, priority: TaskPriority): Promise<void>;
	setLabels(id: string, labelIds: string[]): Promise<void>;
	createLabel(projectId: string, name: string): Promise<Label>;
	createTask(init?: { status?: TaskStatus; customColumnId?: string }): void;
	launch(id: string): Promise<void>;
	/** dev3 asks the user first. */
	remove(id: string, kind: "cancel" | "delete"): Promise<void>;

	/** Columns belong to a project: each of these rejects on a space board. */
	renameColumn(status: TaskStatus, name: string | null): Promise<void>;
	createColumn(): Promise<string | null>;
	renameCustomColumn(columnId: string, name: string): Promise<void>;
	deleteCustomColumn(columnId: string): Promise<void>;
	reorderColumns(order: string[]): Promise<void>;
}

export interface TaskCardProps {
	task: Task;
	onDragStart?(taskId: string): void;
	isMoving?: boolean;
	onSetMoving?(taskId: string, moving: boolean): void;
}

export interface LineageNode {
	readonly id: string;
	readonly projectId: string;
	readonly projectName: string;
	readonly seq: number;
	readonly variantIndex: number | null;
	readonly status: TaskStatus;
	/** Null while streamer mode hides it. */
	readonly title: string | null;
}

// ── Palette commands ─────────────────────────────────────────────────────────

export interface Command {
	id: string;
	title: Title;
	/** `project`: the screen belongs to a project. `task`: a task is open. */
	scope?: "always" | "project" | "task";
	order?: number;
	/** Shown only when this returns exactly `true`. */
	when?(cmd: CommandWhere): boolean;
	run(cmd: CommandRun): void | Promise<void>;
}

export interface CommandWhere {
	readonly projectId: string | null;
	readonly taskId: string | null;
	readonly locale: Locale;
	/** The open task runs Bobr, dev3's built-in agent, so it shows a conversation. */
	readonly harnessTask: boolean;
}

export interface CommandRun extends CommandWhere {
	openDashboard(): void;
	openProject(projectId: string): void;
	readonly toast: { info(message: string): void; success(message: string): void; error(message: string): void };
}

// ── dev3 conversations ───────────────────────────────────────────────────────

export interface ConversationScope {
	readonly projectId: string;
	readonly taskId: string;
	readonly locale: Locale;
}

/** What a block, a tool card and a panel may do in their chat (API 1.5.0). */
export interface ConversationActions {
	/**
	 * Sends up to 4,000 characters to the agent and shows them in the chat as "Sent with <your extension>". Call it straight in
	 * the handler of a click or key press, not after an `await`, on a timer or while drawing. One press sends once.
	 * It never rejects, and dev3 tells the user why a message was not sent.
	 */
	readonly reply: (text: string) => Promise<ReplyResult>;
	/** False while the chat takes nothing from an extension: disable your button. */
	readonly canReply: boolean;
	/** An address for a picture, sound or video in the task's worktree, by its relative path; `null` for anything else. */
	readonly mediaUrl: (path: string) => Promise<string | null>;
}

export type ReplyResult =
	| { readonly sent: true }
	/** `closed`: read-only, finished, or no chat around the item. `too-many`: over 10 messages a minute. */
	| { readonly sent: false; readonly reason: "not-pressed" | "bad-text" | "too-many" | "asleep" | "foreign-code" | "closed" | "offline" | "failed" };

export interface MarkdownBlockRenderer {
	id: string;
	/** Fence languages, lower-case. */
	languages: readonly string[];
	order?: number;
	/** A plain function, so no hooks in it. `null` leaves the block to the next renderer. */
	render(block: CodeBlock): Drawable;
}

export interface CodeBlock extends ConversationActions {
	readonly code: string;
	readonly language: string;
	/** The rest of the fence line. */
	readonly meta: string | null;
	/** False while the reply is still arriving. */
	readonly complete: boolean;
	readonly scope: ConversationScope;
	/** dev3's own reply renderer, which checks links and holds images back. */
	readonly Markdown: HostComponent<{ body: string }>;
}

export interface ToolRenderer {
	id: string;
	/** Tool names, exactly as the agent calls them. `ask_user`, `offer_task_message` and `show_permission_requests` are refused. */
	tools: readonly string[];
	order?: number;
	/** A plain function, so no hooks in it. `next()` is dev3's own card, or the next renderer's. */
	render(call: ToolCall, next: () => Drawable): Drawable;
}

export interface ToolCall extends ConversationActions {
	readonly id: string;
	readonly name: string;
	readonly args: Readonly<Record<string, unknown>>;
	/** `failed`: it ended with an error (`isError` is true). `unfinished`: the turn stopped first. `not-run`: the user declined it. */
	readonly state: "running" | "done" | "failed" | "unfinished" | "not-run";
	/** Null until it has ended. */
	readonly output: string | null;
	readonly isError: boolean;
	readonly patch: string | null;
	/** The end of its live output, only while it runs. */
	readonly tail: string | null;
	readonly scope: ConversationScope;
}

export interface ConversationPanel {
	id: string;
	/** 1-40 characters per locale. The palette offers "Open <title>". */
	title: Title;
	order?: number;
	/** Offered only when this returns exactly `true`; without it, on every Bobr task. */
	when?(scope: ConversationScope): boolean;
	component: Component<ConversationPanelProps>;
}

export interface ConversationPanelProps extends ConversationScope, ConversationActions {
	readonly messages: readonly ConversationMessage[];
	/** A turn is running now. */
	readonly running: boolean;
	close(): void;
}

/** A stored message. Skip a `role` you do not know: dev3 adds them. */
export type ConversationMessage = { readonly id: string; readonly at: string } & (
	| { readonly role: "user"; readonly text: string }
	| { readonly role: "assistant"; readonly blocks: readonly ConversationBlock[]; readonly model?: string; readonly error?: string; readonly stopped?: true }
	| { readonly role: "approval"; readonly blocks: readonly ConversationBlock[] }
	| { readonly role: "crash-continuation" }
	| { readonly role: "images-left-out"; readonly blocks: readonly ConversationBlock[] }
	| { readonly role: "compaction" }
);

export type ConversationBlock =
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "thinking"; readonly text: string }
	/** `result` is absent until the tool has ended. */
	| { readonly kind: "tool"; readonly id: string; readonly name: string; readonly args: Readonly<Record<string, unknown>>; readonly result?: { readonly text: string; readonly isError: boolean } };
