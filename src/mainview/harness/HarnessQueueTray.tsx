import { type DragEvent, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { HarnessQueue, HarnessQueueItem } from "../../shared/harness-conversation";
import { type TranslationKey, useT } from "../i18n";
import { matchesShortcut } from "../keymap";
import { api } from "../rpc";

interface HarnessQueueTrayProps {
	projectId: string;
	taskId: string;
	queue: HarnessQueue;
	running: boolean;
	onError: (message: string) => void;
	/** Takes back an edit whose row went out before it was saved. */
	onRestore?: (text: string) => void;
	/** Takes a pending steer back into the composer; resolves with what came of it. */
	onRecall?: (item: HarnessQueueItem) => Promise<SteerRecallOutcome>;
	/** Steers whose recall is on its way. */
	recalling?: ReadonlySet<string>;
}

export type SteerRecallOutcome = "recalled" | "delivered" | "gone" | "failed";

const RECALL_ANNOUNCEMENT = {
	recalled: "harness.steerRecalled",
	delivered: "harness.steerRecallTooLate",
	gone: "harness.steerRecallGone",
	failed: "harness.steerRecallFailedShort",
} as const satisfies Record<SteerRecallOutcome, TranslationKey>;

const NO_RECALLS: ReadonlySet<string> = new Set();

/** Collapsed per task for this window: the tray stays as small as the user left it. */
const collapsedTasks = new Set<string>();

const ICON_BUTTON = "ghost flex size-7 shrink-0 items-center justify-center !rounded-lg !border-transparent !p-0 text-fg-3 hover:!translate-y-0 hover:!border-transparent hover:bg-elevated-hover hover:text-fg max-sm:size-9 [@media(pointer:coarse)]:size-9";

/** Rows the user can move: steers are already pi's, it takes them at the next step, so they lead the tray. */
const movable = (item: HarnessQueueItem) => item.kind !== "steer";

function senderName(item: HarnessQueueItem): string | null {
	if (!item.from) return null;
	return item.from.kind === "task" ? item.from.ref : item.from.label;
}

function Glyph({ item, position }: { item: HarnessQueueItem; position: number }) {
	const t = useT();
	if (item.kind === "steer") {
		return (
			<span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-md bg-accent/15 text-accent-emphasis">
				<SteerIcon className="size-3" />
			</span>
		);
	}
	if (item.kind === "agent") {
		const coordinator = item.from?.kind === "task" && item.from.role === "coordinator";
		return (
			<span aria-hidden="true" className={`flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md px-1 text-dense font-bold uppercase leading-none ${coordinator ? "bg-role-coordinator/15 text-role-coordinator" : "bg-agent/15 text-agent"}`}>
				{t(coordinator ? "harness.badgeCoordinator" : "harness.badgePeer")}
			</span>
		);
	}
	return (
		<span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-md bg-edge/30 text-dense font-semibold tabular-nums text-fg-2">
			{position}
		</span>
	);
}

export function SteerIcon({ className }: { className: string }) {
	return (
		<svg aria-hidden="true" viewBox="0 0 16 16" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
			<path d="M3 3v4.5A2.5 2.5 0 0 0 5.5 10H13M10 7l3 3-3 3" />
		</svg>
	);
}

function Attachments({ item }: { item: HarnessQueueItem }) {
	const t = useT();
	return (
		<>
			{item.images > 0 && <span className="ms-1.5 inline-flex shrink-0 rounded-md bg-edge/30 px-1.5 text-micro text-fg-2 tabular-nums">{t.plural("harness.queueImages", item.images)}</span>}
			{item.pastes > 0 && <span className="ms-1.5 inline-flex shrink-0 rounded-md bg-edge/30 px-1.5 text-micro text-fg-2 tabular-nums">{t.plural("harness.queuePastes", item.pastes)}</span>}
		</>
	);
}

/**
 * The composer's "Up next" tray: what the agent gets after this run (or now, steered). The user's own rows can be
 * edited in place, steered or sent now, and removed; every row but a steer can be moved, by its handle or Alt+↑/↓.
 */
function HarnessQueueTray({ projectId, taskId, queue, running, onError, onRestore, onRecall, recalling = NO_RECALLS }: HarnessQueueTrayProps) {
	const t = useT();
	const [order, setOrder] = useState<string[] | null>(null);
	const [collapsed, setCollapsed] = useState(() => collapsedTasks.has(taskId));
	const [editing, setEditing] = useState<{ id: string; text: string; loading: boolean; saving?: boolean } | null>(null);
	const [focusId, setFocusId] = useState<string | null>(null);
	const [dragId, setDragId] = useState<string | null>(null);
	const [dropAt, setDropAt] = useState<number | null>(null);
	const [announcement, setAnnouncement] = useState("");
	const rows = useRef(new Map<string, HTMLLIElement>());
	const editor = useRef<HTMLTextAreaElement>(null);

	// The host's order wins on every push: a move the user made is in it by then.
	useEffect(() => setOrder(null), [queue]);
	useEffect(() => setCollapsed(collapsedTasks.has(taskId)), [taskId]);
	// The row went out while it was being edited: what the user typed goes back to the composer (review 2744 W2).
	useEffect(() => {
		if (!editing || queue.items.some((item) => item.id === editing.id)) return;
		setEditing(null);
		if (!editing.loading && editing.text.trim()) onRestore?.(editing.text);
	}, [queue, editing, onRestore]);

	const byId = new Map(queue.items.map((item) => [item.id, item]));
	const moving = queue.items.filter(movable);
	const ordered = order ? order.flatMap((id) => (byId.has(id) ? [byId.get(id) as HarnessQueueItem] : [])) : moving;
	const steers = queue.items.filter((item) => !movable(item));
	const items = [...steers, ...ordered];
	const own = items.filter((item) => item.kind === "you");
	const tabStop = items.some((item) => item.id === focusId) ? focusId : items[0]?.id;

	useLayoutEffect(() => {
		if (!editing || editing.loading) return;
		const input = editor.current;
		if (!input) return;
		input.style.height = "auto";
		input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
	}, [editing]);

	if (items.length === 0) return null;

	const fail = (key: TranslationKey) => (err: unknown) => onError(t(key, { error: String((err as Error)?.message ?? err) }));
	const params = { projectId, taskId };

	const move = (ids: string[], moved: string) => {
		setOrder(ids);
		const position = ids.indexOf(moved) + 1;
		setAnnouncement(t("harness.queueMoved", { position: String(position), total: String(ids.length) }));
		api.request.reorderHarnessQueue({ ...params, ids }).catch((err) => {
			setOrder(null);
			fail("harness.queueUpdateFailed")(err);
		});
	};
	const step = (id: string, by: -1 | 1) => {
		const ids = ordered.map((item) => item.id);
		const from = ids.indexOf(id);
		const to = from + by;
		if (from < 0 || to < 0 || to >= ids.length) return;
		ids.splice(from, 1);
		ids.splice(to, 0, id);
		move(ids, id);
		requestAnimationFrame(() => rows.current.get(id)?.focus());
	};

	const startEdit = (item: HarnessQueueItem) => {
		setEditing({ id: item.id, text: item.text, loading: true });
		api.request.getQueuedHarnessMessage({ ...params, id: item.id }).then(
			(message) => {
				if (!message) return setEditing(null);
				setEditing((current) => (current?.id === item.id ? { ...current, text: message.text, loading: false } : current));
				requestAnimationFrame(() => {
					const input = editor.current;
					input?.focus();
					input?.setSelectionRange(input.value.length, input.value.length);
				});
			},
			(err) => {
				setEditing(null);
				fail("harness.queueUpdateFailed")(err);
			},
		);
	};
	const endEdit = (id: string) => {
		setEditing(null);
		requestAnimationFrame(() => rows.current.get(id)?.focus());
	};
	// The editor stays open until the save lands: a failed one keeps the text (review 2744 W2).
	const saveEdit = () => {
		if (!editing || editing.loading || editing.saving || !editing.text.trim()) return;
		const { id, text } = editing;
		setEditing({ ...editing, saving: true });
		api.request.updateQueuedHarnessMessage({ ...params, id, text }).then(
			() => {
				setEditing((current) => (current?.id === id ? null : current));
				requestAnimationFrame(() => rows.current.get(id)?.focus());
			},
			(err) => {
				setEditing((current) => (current?.id === id ? { ...current, saving: false } : current));
				fail("harness.queueUpdateFailed")(err);
			},
		);
	};
	const remove = (item: HarnessQueueItem) => {
		const next = items[items.indexOf(item) + 1] ?? items[items.indexOf(item) - 1];
		setAnnouncement(t("harness.queueRemoved"));
		api.request.takeQueuedHarnessMessage({ ...params, id: item.id }).catch(fail("harness.queueUpdateFailed"));
		if (next) {
			setFocusId(next.id);
			requestAnimationFrame(() => rows.current.get(next.id)?.focus());
		}
	};
	const recall = (item: HarnessQueueItem) => {
		if (!onRecall || recalling.has(item.id)) return;
		setAnnouncement(t("harness.steerRecalling"));
		void onRecall(item).then((outcome) => setAnnouncement(t(RECALL_ANNOUNCEMENT[outcome])));
	};
	const flush = (id?: string) => api.request.flushHarnessQueue({ ...params, ...(id ? { id } : {}) }).catch(fail("harness.queueUpdateFailed"));
	const setTogether = (together: boolean) => api.request.setHarnessQueueTogether({ ...params, together }).catch(fail("harness.queueUpdateFailed"));
	const toggleCollapsed = () => {
		const next = !collapsed;
		if (next) collapsedTasks.add(taskId);
		else collapsedTasks.delete(taskId);
		setCollapsed(next);
	};

	const onRowKeyDown = (e: KeyboardEvent<HTMLLIElement>, item: HarnessQueueItem) => {
		if (e.target !== e.currentTarget) return;
		const index = items.indexOf(item);
		if (movable(item) && matchesShortcut(e.nativeEvent, "harness-queue-move-up", { typing: false })) {
			e.preventDefault();
			return step(item.id, -1);
		}
		if (movable(item) && matchesShortcut(e.nativeEvent, "harness-queue-move-down", { typing: false })) {
			e.preventDefault();
			return step(item.id, 1);
		}
		if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.altKey && !e.metaKey && !e.ctrlKey) {
			e.preventDefault();
			const next = items[index + (e.key === "ArrowUp" ? -1 : 1)];
			if (next) {
				setFocusId(next.id);
				rows.current.get(next.id)?.focus();
			}
			return;
		}
		if (item.kind === "steer" && onRecall && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === "Enter" || e.key === "Delete" || e.key === "Backspace")) {
			e.preventDefault();
			recall(item);
			return;
		}
		if (item.kind !== "you") return;
		if (matchesShortcut(e.nativeEvent, "harness-queue-flush-row", { typing: false })) {
			e.preventDefault();
			if (!queue.waitsFor) void flush(item.id);
			return;
		}
		if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
			e.preventDefault();
			startEdit(item);
		} else if (e.key === "Delete" || e.key === "Backspace") {
			e.preventDefault();
			remove(item);
		}
	};

	// A drop lands before the row under the pointer's upper half, after it below.
	const onDragOver = (e: DragEvent<HTMLLIElement>, index: number) => {
		if (!dragId) return;
		e.preventDefault();
		e.stopPropagation();
		const box = e.currentTarget.getBoundingClientRect();
		setDropAt(Math.min(e.clientY < box.top + box.height / 2 ? index : index + 1, ordered.length));
	};
	const onDrop = (e: DragEvent) => {
		if (!dragId) return;
		e.preventDefault();
		e.stopPropagation();
		if (dropAt !== null) {
			const ids = ordered.map((item) => item.id);
			const from = ids.indexOf(dragId);
			ids.splice(from, 1);
			ids.splice(dropAt > from ? dropAt - 1 : dropAt, 0, dragId);
			if (ids.some((id, index) => id !== ordered[index]?.id)) move(ids, dragId);
		}
		setDragId(null);
		setDropAt(null);
	};

	const hint = queue.held
		? t("harness.queueHeldHint")
		: queue.waitsFor === "question"
			? t("harness.queueWaitsQuestion")
			: queue.waitsFor === "approval"
				? t("harness.queueWaitsApproval")
				: running && moving.length > 0
					? t(queue.together ? "harness.queueTogetherHint" : "harness.queueOneByOneHint")
					: null;
	const flushLabel = running ? (own.length ? t("harness.steerAllNow") : null) : queue.waitsFor ? null : t("harness.sendNow");
	const count = moving.length + steers.length;

	return (
		<section
			aria-label={t("harness.upNext")}
			className="mx-3.5 rounded-t-2xl bg-elevated px-1.5 pb-1.5 pt-1 shadow-[0_0_0_1px_rgb(var(--border-default)/0.55)]"
			data-testid="harness-queue-tray"
			data-held={queue.held || undefined}
		>
			<header className="flex min-h-8 min-w-0 items-center gap-2 ps-1.5">
				<button
					type="button"
					onClick={toggleCollapsed}
					aria-expanded={!collapsed}
					aria-controls={`harness-queue-${taskId}`}
					className={`ghost flex shrink-0 items-center gap-1.5 !rounded-md !border-transparent !px-1 !py-0.5 text-micro font-bold uppercase tracking-wider hover:!translate-y-0 hover:!border-transparent ${queue.held ? "text-warning-strong" : "text-fg-2"}`}
					data-testid="harness-queue-toggle"
				>
					<svg aria-hidden="true" viewBox="0 0 16 16" className={`size-3 transition-transform duration-150 ${collapsed ? "-rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
						<path d="M4 6l4 4 4-4" />
					</svg>
					{t(queue.held ? "harness.queueHeld" : "harness.upNext")}
					<span className="rounded-full bg-edge/35 px-1.5 text-micro font-semibold normal-case tracking-normal tabular-nums">{count}</span>
				</button>
				{hint && <span className={`min-w-0 flex-1 truncate text-xs ${queue.held ? "text-warning-strong" : "text-fg-3"}`} data-testid="harness-queue-hint">{hint}</span>}
				{!hint && <span className="flex-1" />}
				{moving.length > 1 && (
					<button
						type="button"
						role="switch"
						aria-checked={queue.together}
						onClick={() => void setTogether(!queue.together)}
						className="ghost flex shrink-0 items-center gap-1.5 !rounded-full !border-transparent !px-2 !py-0.5 text-xs text-fg-2 hover:!translate-y-0 hover:!border-transparent hover:text-fg"
						data-testid="harness-queue-together"
					>
						<span aria-hidden="true" className={`relative h-3.5 w-6 shrink-0 rounded-full transition-colors duration-150 ${queue.together ? "bg-accent" : "bg-base ring-1 ring-inset ring-edge-active"}`}>
							<span className={`absolute left-0.5 top-0.5 size-2.5 rounded-full bg-white shadow-sm transition-transform duration-150 ease-[cubic-bezier(0.2,0,0,1)] ${queue.together ? "translate-x-2.5" : ""}`} />
						</span>
						{t("harness.sendTogether")}
					</button>
				)}
				{flushLabel && (
					<button
						type="button"
						onClick={() => void flush()}
						className={`shrink-0 !rounded-full !border-transparent !px-2.5 !py-0.5 text-xs font-semibold hover:!translate-y-0 ${queue.held ? "!bg-warning/15 text-warning-strong hover:!bg-warning/25" : "!bg-accent/15 text-accent-emphasis hover:!bg-accent/25"}`}
						data-testid="harness-queue-flush"
					>
						{flushLabel}
					</button>
				)}
			</header>
			{!collapsed && (
				<ul id={`harness-queue-${taskId}`} aria-label={t("harness.queueListLabel")} className="mt-0.5 flex max-h-[9.75rem] flex-col gap-0.5 overflow-y-auto" onDragOver={(e) => dragId && e.preventDefault()} onDrop={onDrop} data-testid="harness-queue-list">
					{items.map((item, row) => {
						const index = row - steers.length;
						const mine = item.kind === "you";
						const isEditing = editing?.id === item.id;
						const position = ordered.indexOf(item) + 1;
						const name = senderName(item);
						return (
							<li
								key={item.id}
								ref={(node) => {
									if (node) rows.current.set(item.id, node);
									else rows.current.delete(item.id);
								}}
								tabIndex={item.id === tabStop ? 0 : -1}
								onFocus={(e) => e.target === e.currentTarget && setFocusId(item.id)}
								onKeyDown={(e) => onRowKeyDown(e, item)}
								onDragOver={(e) => movable(item) && onDragOver(e, index)}
								onDrop={onDrop}
								aria-label={mine ? t("harness.queueRowYou", { position: String(position), text: item.text }) : item.kind === "steer" ? t("harness.queueRowSteer", { text: item.text }) : undefined}
								aria-describedby={mine && !isEditing ? `harness-queue-help-${taskId}` : item.kind === "steer" && onRecall ? `harness-queue-steer-help-${taskId}` : undefined}
								aria-busy={recalling.has(item.id) || undefined}
								className={`group relative grid min-h-9 grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-2 rounded-[10px] py-1 pe-1 ps-0.5 text-sm outline-none transition-colors duration-100 hover:bg-elevated-hover focus-visible:bg-elevated-hover focus-visible:ring-2 focus-visible:ring-accent/60 motion-safe:animate-slide-up ${dragId === item.id ? "opacity-40" : ""} ${isEditing ? "bg-elevated-hover" : ""}`}
								data-testid="harness-queue-item"
								data-kind={item.kind}
							>
								{dropAt !== null && movable(item) && (dropAt === index || (dropAt === ordered.length && index === ordered.length - 1)) && (
									<span aria-hidden="true" className={`pointer-events-none absolute inset-x-2 h-0.5 rounded-full bg-accent ${dropAt === index ? "-top-px" : "-bottom-px"}`} />
								)}
								{movable(item) ? (
									<span
										draggable
										onDragStart={(e) => {
											e.dataTransfer.effectAllowed = "move";
											e.dataTransfer.setData("text/x-dev3-queue", item.id);
											setDragId(item.id);
										}}
										onDragEnd={() => {
											setDragId(null);
											setDropAt(null);
										}}
										title={t("harness.queueMoveHint")}
										aria-hidden="true"
										className="flex h-7 w-3.5 cursor-grab items-center justify-center text-fg-muted opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 active:cursor-grabbing max-sm:opacity-100 [@media(pointer:coarse)]:opacity-100"
										data-testid="harness-queue-handle"
									>
										<svg viewBox="0 0 8 14" className="h-3.5 w-2" fill="currentColor">
											<circle cx="2" cy="2" r="1.1" /><circle cx="6" cy="2" r="1.1" /><circle cx="2" cy="7" r="1.1" /><circle cx="6" cy="7" r="1.1" /><circle cx="2" cy="12" r="1.1" /><circle cx="6" cy="12" r="1.1" />
										</svg>
									</span>
								) : (
									<span className="w-3.5" />
								)}
								<Glyph item={item} position={position} />
								{isEditing ? (
									<div className="col-span-2 flex min-w-0 flex-col gap-1 py-0.5">
										<textarea
											ref={editor}
											rows={1}
											value={editing.text}
											disabled={editing.loading}
											readOnly={editing.saving}
											aria-busy={editing.saving || undefined}
											aria-label={t("harness.queueEditLabel")}
											onChange={(e) => setEditing({ ...editing, text: e.target.value })}
											onKeyDown={(e) => {
												if (e.nativeEvent.isComposing) return;
												if (e.key === "Escape") {
													e.preventDefault();
													e.stopPropagation();
													endEdit(item.id);
												} else if (e.key === "Enter" && !e.shiftKey) {
													e.preventDefault();
													saveEdit();
												}
											}}
											className="max-h-40 min-h-[2rem] w-full resize-none rounded-lg !border-accent/60 !bg-base px-2 py-1.5 text-sm focus-visible:outline-none"
											data-testid="harness-queue-editor"
										/>
										<span className="px-0.5 text-micro text-fg-muted">{t("harness.queueEditHint")}</span>
									</div>
								) : (
									<>
										<span className="flex min-w-0 items-center">
											{name && <span className={`me-1.5 shrink-0 text-xs font-semibold ${item.from?.kind === "task" && item.from.role === "coordinator" ? "text-role-coordinator" : "text-agent"}`}>{name}</span>}
											{mine ? (
												<button
													type="button"
													tabIndex={-1}
													onClick={() => startEdit(item)}
													className="ghost min-w-0 truncate !rounded-none !border-0 !bg-transparent !p-0 text-start text-sm text-fg hover:!translate-y-0"
													data-testid="harness-queue-text"
												>
													{item.text || "\u00a0"}
												</button>
											) : (
												<span className={`min-w-0 truncate ${item.kind === "steer" ? "text-fg-2" : "text-fg"}`} data-testid="harness-queue-text">
													{item.subject ?? item.text}
												</span>
											)}
											<Attachments item={item} />
										</span>
										{item.kind === "steer" ? (
											<span className="flex shrink-0 items-center gap-1">
												<span className="flex items-center gap-1.5 ps-1 text-xs text-accent-emphasis" title={t(recalling.has(item.id) ? "harness.steerRecalling" : "harness.steerPending")} data-testid="harness-queue-steer-pending">
													<span aria-hidden="true" className="relative flex size-1.5">
														{!recalling.has(item.id) && <span className="absolute inset-0 rounded-full bg-accent motion-safe:animate-ping" />}
														<span className="relative size-1.5 rounded-full bg-accent" />
													</span>
													<span className="max-sm:sr-only">{t(recalling.has(item.id) ? "harness.steerRecalling" : "harness.steerPending")}</span>
												</span>
												{onRecall && (
													<button
														type="button"
														tabIndex={-1}
														onClick={() => recall(item)}
														disabled={recalling.has(item.id)}
														aria-label={t("harness.steerRecall")}
														title={t("harness.steerRecallHint")}
														className={`${ICON_BUTTON} disabled:!cursor-wait disabled:opacity-50`}
														data-testid="harness-queue-steer-recall"
													>
														<svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
													</button>
												)}
											</span>
										) : mine ? (
											<span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 max-sm:opacity-100 [@media(pointer:coarse)]:opacity-100">
												{!queue.waitsFor && (
													<button type="button" tabIndex={-1} onClick={() => void flush(item.id)} aria-label={t(running ? "harness.steerNow" : "harness.sendNow")} title={t(running ? "harness.steerNow" : "harness.sendNow")} className={`${ICON_BUTTON} !text-accent-emphasis`} data-testid="harness-queue-item-flush">
														{running ? (
															<SteerIcon className="size-3.5" />
														) : (
															<svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" /></svg>
														)}
													</button>
												)}
												<button type="button" tabIndex={-1} onClick={() => startEdit(item)} aria-label={t("harness.queueEditLabel")} title={t("harness.queueEditLabel")} className={ICON_BUTTON} data-testid="harness-queue-item-edit">
													<svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M11.5 2.5l2 2L6 12l-2.75.75L4 10l7.5-7.5z" /></svg>
												</button>
												<button type="button" tabIndex={-1} onClick={() => remove(item)} aria-label={t("harness.queueRemove")} title={t("harness.queueRemove")} className={ICON_BUTTON} data-testid="harness-queue-item-remove">
													<svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
												</button>
											</span>
										) : (
											<span className="shrink-0 pe-1.5 text-xs text-fg-3">{t("harness.queueReadOnly")}</span>
										)}
									</>
								)}
							</li>
						);
					})}
				</ul>
			)}
			<p id={`harness-queue-help-${taskId}`} className="sr-only">
				{t("harness.queueRowHelp")}
			</p>
			<p id={`harness-queue-steer-help-${taskId}`} className="sr-only">
				{t("harness.queueSteerRowHelp")}
			</p>
			<p className="sr-only" aria-live="polite" data-testid="harness-queue-announcement">
				{announcement}
			</p>
		</section>
	);
}

export default HarnessQueueTray;
