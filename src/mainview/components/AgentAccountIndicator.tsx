import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type {
	AgentAccount,
	AgentAccountIdentity,
	AgentAccountKind,
	AgentAccountsState,
	AgentApiProfileInfo,
	ClaudePickLaunch,
	ClaudePickLaunches,
	PinnedClaudeLogin,
	ProjectClaudeLogin,
} from "../../shared/agent-accounts";
import { AUTO_ACCOUNT_ID, type ProjectClaudeBackend, agentAccountKind, codexWorkspaceIdNeeded, isAgentDirAccountKind, isAutoAccountId, isRoutableAccountKind, shortClaudeConfigDir, shortCodexWorkspaceId } from "../../shared/agent-accounts";
import { agyQuotaFamily, exclusionKey, narrowAgySnapshot, type AgyQuotaFamily } from "../../shared/account-routing";
import { autoCandidateTotal, autoReasonText, useAutoAccountPreview } from "./auto-account-ui";
import type { CodingAgent } from "../../shared/types";
import { findAgentConfig } from "../../shared/agent-live-models";
import { DEV3_AGENT_ID } from "../../shared/dev3-agent";
import { type HarnessAccountInfo, type HarnessAccountsState, type HarnessSignInState, dev3FallbackAccount, harnessAccountEmail } from "../../shared/harness-accounts";
import { HarnessIcon } from "../harness/HarnessIcon";
import HarnessAccountName, { harnessSignInKindText } from "../harness/HarnessAccountName";
import HarnessSignInModal from "./global-settings/HarnessSignInModal";
import type {
	AgentRateLimitSnapshot,
	AgentRateLimitsReport,
	ClaudeLoginScope,
	RateLimitWindow,
	SpendLimit,
} from "../../shared/rate-limits";
import {
	RATE_LIMIT_DANGER_PERCENT,
	findAgySnapshotByEmail,
	findRateLimitSnapshot,
	formatResetDelta,
	hasReportedLimits,
	isUnlimitedRateLimitSnapshot,
} from "../../shared/rate-limits";
import { api } from "../rpc";
import { toast } from "../toast";
import { useT, type TranslationKey } from "../i18n";
import { OPEN_SETTINGS_SECTION_EVENT } from "../state";
import { useOverlayLayer } from "../utils/useOverlayLayer";
import { useStreamerMode } from "../streamer-mode";
import { CapturedAgeSuffix, LimitsNotReported, UsageBar, severityText, useSpendLimitDetail, useWindowLabel, windowCaptureTimes } from "./rate-limit-ui";

/** Fired on window after any account mutation (switch from this popover,
 *  add/remove/switch in Settings → Agent Accounts), so every mounted listener
 *  (indicators in variant rows, the settings section) refetches without a
 *  push channel. */
export const AGENT_ACCOUNTS_CHANGED_EVENT = "dev3:agentAccountsChanged";

export function notifyAgentAccountsChanged(): void {
	window.dispatchEvent(new CustomEvent(AGENT_ACCOUNTS_CHANGED_EVENT));
}

/** Deep-links to Settings → Accounts, the canonical (and only) place where an
 *  account is added. Adding one is a terminal login flow, so it cannot be
 *  inlined into this popover — the popover only points at it. */
export function openAgentAccountSettings(): void {
	window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, { detail: "accounts" }));
}

/** What a launch surface does when the user takes the add-account link: the
 *  dialog has to close (Settings is a screen, not an overlay), and nothing was
 *  launched — so say both out loud instead of leaving a silent dead end. */
export function leaveLaunchForAccountSettings(close: () => void, notice: string): void {
	close();
	openAgentAccountSettings();
	toast.info(notice, { source: "settings" });
}

/** The registry a launch of `agent` with `configId` draws from: the config's command override,
 *  then the declared family — the same resolution `validateChoice` applies on the bun side. */
export function agentAccountKindFor(agent: CodingAgent | null | undefined, configId?: string | null): AgentAccountKind | null {
	if (!agent) return null;
	const override = configId ? findAgentConfig(agent, configId)?.baseCommandOverride : undefined;
	return agentAccountKind(override || agent.baseCommand, agent.agentFamily);
}

export function useAgentAccountsState(enabled: boolean): AgentAccountsState | null {
	const [state, setState] = useState<AgentAccountsState | null>(null);
	const reload = useCallback(() => {
		api.request
			.listAgentAccounts()
			.then(setState)
			.catch(() => {});
	}, []);
	useEffect(() => {
		if (!enabled) return;
		reload();
		window.addEventListener(AGENT_ACCOUNTS_CHANGED_EVENT, reload);
		return () => window.removeEventListener(AGENT_ACCOUNTS_CHANGED_EVENT, reload);
	}, [enabled, reload]);
	return enabled ? state : null;
}

/** The login a project pins via `CLAUDE_CONFIG_DIR`, or null when it pins none
 *  (or no project is in scope, e.g. the global Settings switcher). */
function useProjectClaudeLogin(projectId: string | undefined, enabled: boolean): ProjectClaudeLogin | null {
	const [login, setLogin] = useState<ProjectClaudeLogin | null>(null);
	useEffect(() => {
		if (!enabled || !projectId) {
			setLogin(null);
			return;
		}
		let cancelled = false;
		api.request
			.getProjectClaudeLogin({ projectId, purpose: "launch" })
			.then((res) => {
				if (!cancelled) setLogin(res.configDir ? res : null);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [projectId, enabled]);
	return login;
}

/** The resume a picker chooses an account for. The server heals the task's saved conversation the way the resume will. */
export interface PickerResume {
	taskId: string | undefined;
}

/** Where each picker row runs a Claude session, asked of the launcher's resolver. Null until it
 *  answers, and again when the accounts change, so no row folds or claims a folder on a guess. */
function useClaudePickLaunches(
	projectId: string | undefined,
	resume: PickerResume | undefined,
	enabled: boolean,
	accountsKey: string,
): ClaudePickLaunches | null {
	const [launches, setLaunches] = useState<ClaudePickLaunches | null>(null);
	const taskId = resume?.taskId;
	useEffect(() => {
		setLaunches(null);
		// A resume of an unknown task would be answered as a fresh launch.
		if (!enabled || !projectId || (resume && !taskId)) return;
		let cancelled = false;
		// Promise.resolve absorbs a missing RPC method in plain-object api mocks.
		Promise.resolve()
			.then(() => api.request.getClaudePickLaunches(taskId ? { projectId, taskId, resume: true } : { projectId }))
			.then((res) => {
				if (!cancelled && res) setLaunches(res);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [projectId, !!resume, taskId, enabled, accountsKey]);
	return launches;
}

/** Same folder, same project backend: the two picks launch the same session. */
function sameClaudeLaunch(a: ClaudePickLaunch | undefined, b: ClaudePickLaunch): boolean {
	return !!a && a.projectFolder === b.projectFolder && a.backend === b.backend;
}

/**
 * Which Claude login the screen's project uses, for scoping usage to it. Undefined
 * (every login) with no project in scope or until the pin and accounts are known.
 * A managed account overrides any pin, so the scope is then the switchable set.
 */
export function useClaudeLoginScope(
	projectId: string | null | undefined,
	accounts: AgentAccountsState | null,
	refreshKey?: unknown,
): ClaudeLoginScope | undefined {
	const [pin, setPin] = useState<{ projectId: string; configDir: string | null } | null>(null);
	useEffect(() => {
		if (!projectId) return;
		let cancelled = false;
		Promise.resolve()
			.then(() => api.request.getProjectClaudeLogin({ projectId, purpose: "usage" }))
			.then((res) => {
				if (!cancelled) setPin({ projectId, configDir: res?.configDir ?? null });
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [projectId, refreshKey]);
	if (!projectId || !accounts || pin?.projectId !== projectId) return undefined;
	return { configDir: accounts.claude.accounts.length > 0 ? null : pin.configDir };
}

/** Every login a project pins via `CLAUDE_CONFIG_DIR`, for global surfaces that
 *  list them beside `~/.claude`. Re-read when `enabled` turns on. */
export function usePinnedClaudeLogins(enabled = true): PinnedClaudeLogin[] {
	const [logins, setLogins] = useState<PinnedClaudeLogin[]>([]);
	useEffect(() => {
		if (!enabled) return;
		let cancelled = false;
		// Promise.resolve absorbs a missing RPC method in plain-object api mocks.
		Promise.resolve()
			.then(() => api.request.listPinnedClaudeLogins())
			.then((res) => {
				if (!cancelled && Array.isArray(res)) setLogins(res);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [enabled]);
	return logins;
}

/** Rate-limit report, fetched lazily (popover open) + refreshed by push. */
function useAgentRateLimits(enabled: boolean): AgentRateLimitsReport | null {
	const [report, setReport] = useState<AgentRateLimitsReport | null>(null);
	useEffect(() => {
		if (!enabled) return;
		// Promise.resolve wrapper also absorbs a synchronously-missing RPC method
		// (plain-object api mocks in tests); rows just render without usage.
		Promise.resolve()
			.then(() => api.request.getAgentRateLimits())
			.then(setReport)
			.catch(() => {});
		function onUpdate(e: Event) {
			setReport((e as CustomEvent).detail as AgentRateLimitsReport);
		}
		window.addEventListener("rpc:agentRateLimitsUpdated", onUpdate);
		return () => window.removeEventListener("rpc:agentRateLimitsUpdated", onUpdate);
	}, [enabled]);
	return enabled ? report : null;
}

/** One row's rate-limit reading, joined from the report by source + account. */
interface RowUsage {
	/** null = OAuth account with no reading in the 7-day activity window. */
	snap: AgentRateLimitSnapshot | null;
	/** "unreported": a live reading from a plan that reports no limits. */
	state: "used" | "unlimited" | "unreported" | "none";
	/** agy only: the launch model's quota family; the "will fail" warning reads just its windows. */
	agyFamily?: AgyQuotaFamily;
}

interface QuotaLine {
	key: string;
	label: string;
	usedPercent: number;
	resetsAt: number | null;
	detail?: string | null;
	/** Capture time to show on this line; null when another line carries it. */
	capturedAt: number | null;
}

function quotaLines(
	snap: AgentRateLimitSnapshot,
	labelOf: (win: RateLimitWindow) => string,
	spendDetail: (spend: SpendLimit | null | undefined) => string | null,
): QuotaLine[] {
	const monthly = snap.monthlyCredits;
	// Same de-dup as AccountCard: the monthly_credits window mirrors
	// snap.monthlyCredits, which gets its own line.
	const windows = snap.windows.filter((win) => !(win.id === "monthly_credits" && monthly));
	const captured = monthly ? [] : windowCaptureTimes(snap, windows);
	const lines: QuotaLine[] = windows.map((win, index) => ({
		key: win.id,
		label: labelOf(win),
		usedPercent: win.usedPercent,
		resetsAt: win.resetsAt,
		detail: win.id === "spend_limit" ? spendDetail(snap.spendLimit) : null,
		capturedAt: captured[index] ?? null,
	}));
	if (monthly) {
		lines.push({
			key: "monthly",
			label: labelOf({ id: "monthly_credits", usedPercent: 0, resetsAt: null, windowMinutes: null }),
			usedPercent: Math.max(0, 100 - monthly.remainingPercent),
			resetsAt: monthly.resetsAt,
			capturedAt: snap.capturedAt,
		});
	}
	return lines;
}

/** An unlimited account has no bars to show, so the chip carries its whole
 *  reading; every other state renders its numbers in the quota block below. */
function RowHeadline({ usage }: { usage: RowUsage }) {
	const t = useT();
	if (!usage.snap || usage.state !== "unlimited") return null;
	return (
		<span className="text-success-strong text-micro px-1 py-px bg-success/10 rounded font-medium shrink-0">
			{t("rateLimits.unlimited")}
		</span>
	);
}

/** Per-account quota block, always visible: one dense "label · bar · % · reset"
 *  line per limit window. Picking an account is a comparison, so hiding the bars
 *  behind a per-row toggle made every open cost a click (decision: inline). */
function RowQuota({ usage, now }: { usage: RowUsage; now: number }) {
	const t = useT();
	const labelOf = useWindowLabel();
	const spendDetail = useSpendLimitDetail();
	if (!usage.snap || usage.state !== "used") return null;
	const lines = quotaLines(usage.snap, labelOf, spendDetail);
	if (lines.length === 0) return null;
	const launchLines = usage.agyFamily ? quotaLines(narrowAgySnapshot(usage.snap, usage.agyFamily), labelOf, spendDetail) : lines;
	const exhausted = launchLines.some((line) => line.usedPercent >= RATE_LIMIT_DANGER_PERCENT);
	return (
		<span className="mt-1 block">
			{lines.map((line) => {
				const percent = Math.round(line.usedPercent);
				const reset = formatResetDelta(line.resetsAt, now);
				return (
					<span key={line.key} className="mt-1 block">
					{/* Wraps like WindowBarRow: a long localized reading drops under the bar. */}
					<span className="flex flex-wrap items-center gap-x-1.5">
						<span className="min-w-[1.5rem] shrink-0 text-xs text-fg-3 tabular-nums whitespace-nowrap">{line.label}</span>
						<UsageBar percent={line.usedPercent} className="h-1 min-w-[3rem] flex-1" />
						<span className="ml-auto shrink-0 text-xs tabular-nums whitespace-nowrap">
							<span className={`font-semibold ${severityText(percent)}`}>
								{t("rateLimits.percentUsed", { percent: String(percent) })}
							</span>
							{reset && <span className="text-fg-3"> · {t("rateLimits.resetsIn", { time: reset })}</span>}
							{/* Provenance rides a quota line: a reading is only as good as its age,
							    and a separate line per account doubled the block's height. */}
							{line.capturedAt != null && <CapturedAgeSuffix capturedAt={line.capturedAt} now={now} />}
						</span>
					</span>
					{line.detail && <span className="block text-xs text-fg-muted">{line.detail}</span>}
					</span>
				);
			})}
			{exhausted && <span className="mt-1 block text-xs text-danger">{t("rateLimits.quotaExhausted")}</span>}
		</span>
	);
}

const PROJECT_BACKEND_NOTE = {
	bedrock: "launch.projectBackendBedrock",
	vertex: "launch.projectBackendVertex",
	foundry: "launch.projectBackendFoundry",
	"env-auth": "launch.projectBackendEnvAuth",
	gateway: "launch.projectBackendGateway",
	model: "launch.projectBackendModel",
} as const satisfies Record<ProjectClaudeBackend, TranslationKey>;

function identityBadge(identity: AgentAccountIdentity | null): string | null {
	return identity?.planLabel ?? null;
}

function apiHost(info: AgentApiProfileInfo | null): string | null {
	if (!info?.baseUrl) return null;
	try {
		return new URL(info.baseUrl).host;
	} catch {
		return info.baseUrl;
	}
}

interface PopoverRow {
	key: string;
	label: string;
	sub: string | null;
	planLabel: string | null;
	workspaceLabel: string | null;
	isApi: boolean;
	isActive: boolean;
	/** Rate-limit reading for this account; null while the report is loading
	 *  or for API profiles (no OAuth limit windows). */
	usage: RowUsage | null;
	/** null = row is informational only (codex unmanaged login). */
	onSelect: (() => void) | null;
	/** A plain-text line under the row: Auto's reason, or why Auto skips it. */
	note?: string | null;
	/** The note names an account (Auto's pick), so streamer mode blurs it. */
	notePrivate?: boolean;
	/** False for a label that names no account ("Auto (balanced)"). Default true. */
	labelPrivate?: boolean;
}

function SwitcherPopover({
	dev3 = false,
	anchor,
	rows,
	busy,
	hint,
	title,
	subtitle,
	onClose,
	onAddAccount,
	triggerRef,
}: {
	dev3?: boolean;
	anchor: DOMRect;
	rows: PopoverRow[];
	busy: boolean;
	hint: string;
	title: string;
	subtitle: string;
	onClose: () => void;
	onAddAccount: (() => void) | null;
	triggerRef: RefObject<HTMLButtonElement | null>;
}) {
	const t = useT();
	// A native tooltip is not blurred: in streamer mode a row's email must not sit in one.
	const streamer = useStreamerMode();
	const menuRef = useRef<HTMLDivElement>(null);
	const [pos, setPos] = useState({ top: anchor.top, left: anchor.left });
	const [visible, setVisible] = useState(false);
	const now = Date.now();

	// Registers the panel as an overlay layer: Tab reaches it, Escape closes it
	// before the surrounding modal, focus leaving it dismisses it.
	useOverlayLayer(menuRef, { onDismiss: onClose, triggerRef, autoFocus: true });
	useEffect(() => {
		function handleClick(e: MouseEvent) {
			if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
		}
		document.addEventListener("mousedown", handleClick);
		return () => document.removeEventListener("mousedown", handleClick);
	}, [onClose]);

	const reposition = useCallback(() => {
		if (!menuRef.current) return;
		const menu = menuRef.current.getBoundingClientRect();
		const pad = 8;
		const gap = 6;
		// Clamp inside the anchoring dialog when there is one: opening upward covered
		// the dialog's own title and picker fields, opening past its edge hid the
		// panel behind the modal's own chrome.
		const dialog = triggerRef.current?.closest("[role=dialog]")?.getBoundingClientRect() ?? null;
		const minTop = Math.max(pad, dialog ? dialog.top + pad : pad);
		const maxBottom = Math.min(window.innerHeight - pad, dialog ? dialog.bottom - pad : window.innerHeight - pad);
		const below = anchor.bottom + gap;
		const above = anchor.top - menu.height - gap;
		// Prefer BELOW; flip above only when below does not fit the dialog. The final
		// clamp is against the viewport — a panel taller than its dialog must stay
		// fully visible rather than be cut off at the screen edge.
		let top = below;
		if (below + menu.height > maxBottom && above >= minTop) top = above;
		top = Math.max(pad, Math.min(top, window.innerHeight - pad - menu.height));
		const minLeft = Math.max(pad, dialog ? dialog.left + pad : pad);
		const maxRight = Math.min(window.innerWidth - pad, dialog ? dialog.right - pad : window.innerWidth - pad);
		let left = anchor.left;
		if (left + menu.width > maxRight) left = Math.max(minLeft, maxRight - menu.width);
		setPos({ top, left });
		setVisible(true);
	}, [anchor, triggerRef]);

	// The panel grows after mount (usage readings arrive async, rows expand), so
	// measure-once would leave it hanging off the screen.
	useLayoutEffect(() => {
		reposition();
		const panel = menuRef.current;
		if (!panel || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(reposition);
		observer.observe(panel);
		return () => observer.disconnect();
	}, [reposition]);

	const autoFocusKey = (rows.find((row) => row.isActive) ?? rows[0])?.key ?? null;

	return createPortal(
		<div
			ref={menuRef}
			role="menu"
			aria-label={title}
			className="fixed z-[10000] glass-float rounded-xl shadow-2xl shadow-black/40 border border-edge-active py-1.5 w-[25rem] max-w-[calc(100vw-1rem)]"
			// Opacity, not `visibility`, hides the pre-measure frame: a
			// visibility-hidden element cannot take focus, so autofocusing the
			// active row silently did nothing.
			style={{ top: pos.top, left: pos.left, opacity: visible ? 1 : 0 }}
			onClick={(e) => e.stopPropagation()}
		>
			<div className="px-3 pt-2 pb-2 mb-1 border-b border-edge">
				<div className="text-fg-2 text-sm font-semibold uppercase tracking-wider">{title}</div>
				<p className="text-fg-3 text-xs leading-snug mt-1">{subtitle}</p>
			</div>
			{/* Usage bars make a row 3 lines tall, so the list is the part that scrolls —
			    the title block and the provenance hint stay pinned. */}
			<div className="max-h-[min(28rem,60vh)] overflow-y-auto overscroll-contain">
				{rows.map((row) => {
					// Informational rows (codex "unmanaged") and a busy switch stay inert —
					// via aria-disabled, so every row keeps its place in the Tab ring.
					const inert = busy || !row.onSelect;
					const showSub = !!row.sub && row.sub !== row.label && !row.label.includes(row.sub);
					return (
						<div
							key={row.key}
							className={`flex items-start ${inert ? "" : "hover:bg-overlay-hover"} transition-colors`}
						>
							<button
								type="button"
								role="menuitemradio"
								aria-checked={row.isActive}
								aria-disabled={inert || undefined}
								data-overlay-autofocus={row.key === autoFocusKey ? "" : undefined}
								onClick={() => {
									if (inert) return;
									row.onSelect?.();
								}}
								className={`min-w-0 flex-1 text-left pl-3 pr-3 py-2 flex items-start gap-2 focus:bg-elevated-hover ${
									inert ? "cursor-default" : "cursor-pointer"
								}`}
							>
								<span
									aria-hidden
									className={`w-3 h-3 mt-1 rounded-full border-2 shrink-0 ${
										row.isActive ? "border-accent bg-accent" : "border-fg-3"
									}`}
								/>
								<span className="min-w-0 flex-1">
									<span className="flex items-center gap-2 min-w-0">
										<span title={row.label} className={`text-fg text-sm truncate flex-1 ${row.labelPrivate === false ? "" : "streamer-private"}`}>
											{row.label}
										</span>
										{row.isApi ? (
											<span className="text-fg-3 text-micro px-1 py-px bg-raised rounded shrink-0">API</span>
										) : null}
										{row.planLabel ? (
											<span className="text-fg-3 text-micro px-1 py-px bg-raised rounded shrink-0">
												{row.planLabel}
											</span>
										) : null}
										{row.usage ? <RowHeadline usage={row.usage} /> : null}
									</span>
									{showSub || row.workspaceLabel ? (
										<span className="mt-1 flex flex-wrap items-center gap-1.5 min-w-0">
											{showSub ? (
												<span
													title={streamer ? undefined : (row.sub ?? undefined)}
													className="text-fg-3 text-xs font-mono truncate max-w-full streamer-private"
												>
													{row.sub}
												</span>
											) : null}
											{row.workspaceLabel ? (
												<span className="text-fg-3 text-micro px-1 py-px bg-raised rounded max-w-full streamer-private">
													{row.workspaceLabel}
												</span>
											) : null}
										</span>
									) : null}
									{row.note ? (
										<span className={`mt-1 block text-xs text-fg-3 ${row.notePrivate ? "streamer-private" : ""}`}>{row.note}</span>
									) : null}
									{row.usage && row.usage.state === "none" ? (
										<span className="mt-1 block text-xs text-fg-3">{t("rateLimits.noRecentData")}</span>
									) : null}
									{row.usage?.snap && row.usage.state === "unreported" ? (
										<LimitsNotReported capturedAt={row.usage.snap.capturedAt} now={now} className="mt-1 block text-xs text-fg-3" />
									) : null}
									{row.usage ? <RowQuota usage={row.usage} now={now} /> : null}
								</span>
								{row.isActive && (dev3 ? (
									<HarnessIcon name="square-check" className="size-3.5 mt-1 shrink-0 text-accent" />
								) : (
									<svg
										aria-hidden
										className="w-3.5 h-3.5 mt-1 shrink-0 text-accent"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										strokeWidth={2.5}
									>
										<path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
									</svg>
								))}
							</button>
						</div>
					);
				})}
			</div>
			{/* Pinned under the scrolling list: with one account the list is short, but
			    with several the action must not scroll out of reach. Settings owns the
			    login flow — this is a link to it, never a second place to configure. */}
			{onAddAccount ? (
				<div className={`px-1.5 ${rows.length > 0 ? "border-t border-edge mt-1 pt-1" : ""}`}>
					<button
						type="button"
						role="menuitem"
						data-testid="agent-account-add"
						onClick={() => {
							onClose();
							onAddAccount();
						}}
						className="w-full flex items-center gap-1.5 px-1.5 py-1.5 rounded-lg text-accent text-xs font-medium text-left hover:bg-accent/10 focus:bg-accent/10 transition-[color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]"
					>
						{dev3 ? <HarnessIcon name="user-plus" className="size-3.5 shrink-0" /> : <span aria-hidden className="text-sm leading-none">+</span>}
						<span className="truncate">{t(rows.length > 0 ? "launch.accountAddAnother" : "settings.accountsAdd")}</span>
					</button>
				</div>
			) : null}
			<div className="border-t border-edge mt-1 pt-1.5 px-3 pb-1">
				<p className="text-fg-3 text-xs leading-snug">{hint}</p>
			</div>
		</div>,
		document.body,
	);
}

/** The dev3 harness accounts, kept current while `enabled`; null until read or when the read fails. */
export function useHarnessAccounts(enabled: boolean): HarnessAccountsState | null {
	const [state, setState] = useState<HarnessAccountsState | null>(null);
	useEffect(() => {
		if (!enabled) return;
		let alive = true;
		const load = () => {
			Promise.resolve()
				.then(() => api.request.listHarnessAccounts({}))
				.then((next) => alive && setState(next), () => {});
		};
		load();
		window.addEventListener("rpc:harnessAccountsChanged", load);
		return () => {
			alive = false;
			window.removeEventListener("rpc:harnessAccountsChanged", load);
		};
	}, [enabled]);
	return enabled ? state : null;
}

/** The account a dev3 launch with no pick runs on, as the host resolves it: the default, else the first signed in. */
export function dev3LaunchAccount(state: HarnessAccountsState | null, value: string | null | undefined): HarnessAccountInfo | null {
	if (!state) return null;
	if (value) return state.accounts.find((account) => account.id === value) ?? null;
	return dev3FallbackAccount(state.accounts, state.defaultId, (account) => account.signIns.length > 0);
}

/** An account a dev3 launch can run on: resolved as the host does, and signed in to at least one provider. */
export function dev3AccountUsable(state: HarnessAccountsState | null, value: string | null | undefined): boolean {
	return (dev3LaunchAccount(state, value)?.signIns.length ?? 0) > 0;
}

/**
 * True once the accounts are read and some dev3 row has none it could run on: launching it would only fail at its
 * first turn, so the dialog blocks it and the row's account line says why (review-2583 W5).
 */
export function useDev3LaunchBlocked(rows: ReadonlyArray<{ agentId: string | null; accountId?: string | null }>): boolean {
	const dev3Rows = rows.filter((row) => row.agentId === DEV3_AGENT_ID);
	const state = useHarnessAccounts(dev3Rows.length > 0);
	return state !== null && dev3Rows.some((row) => !dev3AccountUsable(state, row.accountId));
}

/** Opens the dev3 harness sign-in in place: no trip to Settings, so nothing in the dialog is lost. */
export function useHarnessSignIn(): { open: (account: HarnessAccountInfo | null) => void; modal: ReactNode } {
	const t = useT();
	const [session, setSession] = useState<{ state: HarnessSignInState; accountLabel: string | null } | null>(null);
	const open = useCallback((account: HarnessAccountInfo | null) => {
		api.request.openHarnessSignIn({ accountId: account?.id ?? null }).then(
			(state) => setSession({ state, accountLabel: account?.label ?? null }),
			(err) => toast.error(err instanceof Error ? err.message : String(err), { source: "settings" }),
		);
	}, []);
	const modal = session ? (
		<HarnessSignInModal key={session.state.sessionId} initial={session.state} accountLabel={session.accountLabel} onClosed={() => setSession(null)} t={t} />
	) : null;
	return { open, modal };
}

/**
 * dev3's own harness draws from its own accounts (Settings → Accounts → dev3 harness), never a terminal agent's. One
 * account per variant for its whole life, so there is no Auto; adding one signs in right here.
 */
function Dev3AccountIndicator({ value, onSelect }: { value?: string | null; onSelect?: (accountId: string | null | undefined) => void }) {
	const t = useT();
	const state = useHarnessAccounts(true);
	const signIn = useHarnessSignIn();
	const [anchor, setAnchor] = useState<DOMRect | null>(null);
	const [busy, setBusy] = useState(false);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const isLocal = !!onSelect;
	const closePopover = useCallback(() => {
		setAnchor(null);
		buttonRef.current?.focus();
	}, []);
	const active = isLocal ? dev3LaunchAccount(state, value) : dev3LaunchAccount(state, undefined);

	async function select(account: HarnessAccountInfo) {
		closePopover();
		if (isLocal) {
			onSelect?.(account.id);
			return;
		}
		setBusy(true);
		try {
			await api.request.setDefaultHarnessAccount({ accountId: account.id });
		} catch (err) {
			toast.error(err instanceof Error ? err.message : String(err), { source: "settings" });
		} finally {
			setBusy(false);
		}
	}

	const rows: PopoverRow[] = (state?.accounts ?? []).map((account) => ({
		key: account.id,
		label: account.label,
		sub:
			account.signIns.length > 0
				? account.signIns.map((signIn) => (signIn.email ? `${harnessSignInKindText(t, signIn)} · ${signIn.email}` : harnessSignInKindText(t, signIn))).join(" · ")
				: t("harnessAccounts.notSignedIn"),
		planLabel: null,
		workspaceLabel: null,
		isApi: false,
		isActive: account.id === active?.id,
		usage: null,
		onSelect: () => void select(account),
	}));
	const label = active?.label ?? t("launch.dev3NoAccount");
	const email = active ? harnessAccountEmail(active) : null;

	return (
		<>
			<button
				ref={buttonRef}
				type="button"
				data-testid="agent-account-trigger"
				aria-haspopup="menu"
				aria-expanded={anchor !== null}
				onClick={() => setAnchor(buttonRef.current?.getBoundingClientRect() ?? null)}
				className="mt-1 flex items-center gap-1 max-w-full text-micro text-fg-3 hover:text-fg transition-colors"
				title={t("launch.dev3AccountTooltip")}
			>
				<HarnessIcon name="circle-user-round" className="size-3 shrink-0" />
				<span title={email ? undefined : label} className={`truncate ${active ? "streamer-private" : ""}`} data-testid="dev3-account-label">
					{active ? <HarnessAccountName t={t} label={label} email={email} signIns={active.signIns} /> : label}
				</span>
				<HarnessIcon name="smallDown" className="size-[0.6875rem] shrink-0 text-fg-muted" />
			</button>
			{isLocal && state && !dev3AccountUsable(state, value) ? (
				<p className="mt-0.5 text-micro text-danger" data-testid="dev3-account-needed">
					{t("launch.dev3NeedsAccount")}{" "}
					<button type="button" onClick={() => signIn.open(active)} className="underline underline-offset-2 hover:text-fg transition-colors">
						{active ? t("launch.dev3SignIn") : t("settings.accountsAdd")}
					</button>
				</p>
			) : null}
			{anchor ? (
				<SwitcherPopover
					dev3
					anchor={anchor}
					rows={rows}
					busy={busy}
					hint={t("launch.dev3AccountHint")}
					title={isLocal ? t("launch.accountForLaunchTitle") : t("launch.accountActiveTitle")}
					subtitle={isLocal ? t("launch.dev3AccountForLaunchSubtitle") : t("launch.accountGlobalSubtitle")}
					onAddAccount={() => signIn.open(null)}
					onClose={closePopover}
					triggerRef={buttonRef}
				/>
			) : null}
			{signIn.modal}
		</>
	);
}

/**
 * The account line under a launch picker, for every agent with accounts of its own: dev3's harness accounts, or the
 * claude/codex/omp/pi registries, keyed on the base command.
 */
export default function AgentAccountIndicator(props: Parameters<typeof TerminalAgentAccountIndicator>[0]) {
	return props.agent?.id === DEV3_AGENT_ID
		? <Dev3AccountIndicator value={props.value} onSelect={props.onSelect} />
		: <TerminalAgentAccountIndicator {...props} />;
}

/**
 * Account pill under the launch picker's Provider field. Two modes:
 *
 * - **Local per-launch selector** (`onSelect` provided): picking writes to the
 *   caller's state for THIS launch only — no global mutation, no confirm. Used
 *   by the spawn dialogs (Launch Variants / Spawn Agent / Bug Hunters).
 * - **Global default switcher** (`onSelect` omitted): picking moves the default
 *   account (billing acknowledgement kept). Used by Settings surfaces.
 *
 * Shown for every claude/codex harness, including the single-login user with no
 * managed accounts at all: the popover is where the account's own limit windows
 * are readable, and hiding it behind "you have two accounts" hid the numbers
 * from the people who most need them to pick a harness (decision:
 * decisions/2026/09/14/always-show-the-launch-account-line.md). Anything that is
 * not claude/codex has no account registry and still renders nothing.
 */
function TerminalAgentAccountIndicator({
	agent,
	configId,
	value,
	onSelect,
	onAddAccount,
	projectId,
	allowAuto = true,
	subtitle,
	resume,
	model,
}: {
	agent: CodingAgent | undefined | null;
	/** The selected preset: its command override can point the launch at another registry. */
	configId?: string | null;
	/** Per-launch selection: `undefined` → the registry default (the preselect);
	 *  `null` → the system login; a string → that managed account. Local mode only. */
	value?: string | null;
	/** When provided the pill is a LOCAL per-launch selector (no global mutation,
	 *  no confirm). When omitted it stays the global default switcher. */
	onSelect?: (accountId: string | null | undefined) => void;
	/** Renders the "add another account" link in the popover footer. A launch
	 *  surface passes what it must do first (close itself); omit it where leaving
	 *  is wrong — the blocked-CLI approval dialog. */
	onAddAccount?: () => void;
	/** The project the launch is for. When its env pins `CLAUDE_CONFIG_DIR`, the
	 *  system-login row names that directory and shows its account instead of
	 *  `~/.claude`'s, because that is the login the session will really use. */
	projectId?: string;
	/** False drops the Auto row: a resume reopens an existing conversation, and Auto only routes new ones. */
	allowAuto?: boolean;
	/** Replaces the per-launch popover subtitle, for a surface whose pick outlives one launch. */
	subtitle?: string;
	/** Set on a resume: the task and its conversation decide where each pick runs. The account the
	 *  project folder is signed in to keeps its own row, because the project row keeps the saved account. */
	resume?: PickerResume;
	/** The preset's model: Auto reads agy limits per model family. */
	model?: string | null;
}) {
	const t = useT();
	const kind = agentAccountKindFor(agent, configId);
	const state = useAgentAccountsState(kind !== null);
	const projectLogin = useProjectClaudeLogin(projectId, kind === "claude");
	const isLocal = !!onSelect;
	// Ask again when an account or a login changes: either moves where a pick runs. Not before both
	// have arrived, or the key changes under the first answer and the question runs twice.
	const claudeAccountsKey = [projectLogin?.identity?.accountId, ...(state?.claude.accounts.map((a) => `${a.id}:${a.identity?.accountId ?? ""}`) ?? [])].join(",");
	const launches = useClaudePickLaunches(projectId, resume, isLocal && kind === "claude" && !!state && !!projectLogin?.configDir, claudeAccountsKey);
	const [anchor, setAnchor] = useState<DOMRect | null>(null);
	const [busy, setBusy] = useState(false);
	// Usage rings only matter while the popover is open — fetch lazily then.
	const report = useAgentRateLimits(anchor !== null);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const routable = allowAuto && isRoutableAccountKind(kind);
	const autoDefault = routable && !!state && state[kind].autoDefault === true;
	// A per-launch choice that is no explicit pick (none or Auto) keeps the project's own folder.
	const keepsProjectLogin = isLocal && kind === "claude" && !!state && !!projectLogin?.configDir && (value === undefined || isAutoAccountId(value));
	const autoSelected = routable && !keepsProjectLogin && (isLocal ? isAutoAccountId(value) || (value === undefined && autoDefault) : autoDefault);
	// Fetched while the popover is open (to decide whether Auto is worth a row)
	// and whenever Auto is the choice (the pill names the account it would use).
	const preview = useAutoAccountPreview(kind, projectId, routable && (anchor !== null || autoSelected), model);

	// Closing the popover hands focus back to the pill that opened it — the panel
	// unmounts, and without this a keyboard user lands on <body>, outside the
	// dialog's own tab ring.
	const closePopover = useCallback(() => {
		setAnchor(null);
		buttonRef.current?.focus();
	}, []);

	const handleSelectLocal = useCallback(
		(accountId: string | null | undefined) => {
			closePopover();
			onSelect?.(accountId);
		},
		[closePopover, onSelect],
	);

	const handleSelectGlobal = useCallback(
		async (accountKind: AgentAccountKind, accountId: string | null) => {
			setBusy(true);
			closePopover();
			try {
				// Setting the DEFAULT account only changes the preselect for future
				// launches (no ~/.codex swap, no running-session cost move), so no
				// confirmation — the per-launch selector is the real guard.
				await api.request.setActiveAgentAccount({ kind: accountKind, accountId });
				notifyAgentAccountsChanged();
			} catch (err) {
				toast.error(err instanceof Error ? err.message : String(err), { source: "settings" });
			} finally {
				setBusy(false);
			}
		},
		[closePopover],
	);

	if (!kind || !state) return null;
	const kindState = state[kind];

	// The effective selected id: the local per-launch value (undefined → the
	// registry default) or, for the global switcher, the registry default itself.
	// A per-launch id belonging to the OTHER kind (the harness was switched after
	// picking) falls back to this kind's default — never shows as "nothing selected".
	const carriedOver = isLocal && typeof value === "string" && !isAutoAccountId(value) && !kindState.accounts.some((a) => a.id === value);
	const effectiveSelectedId = isLocal && value !== undefined && !carriedOver && !isAutoAccountId(value) ? value : kindState.activeId;
	const isRowActive = (id: string | null) => !autoSelected && !keepsProjectLogin && id === effectiveSelectedId;
	// The preview merges the app-wide list into the project's, so tell the two apart here.
	const globallyExcluded = (id: string | null) =>
		isRoutableAccountKind(kind) && state[kind].autoExcluded?.includes(exclusionKey(kind, id)) === true;
	const excludedNote = (id: string | null) =>
		!preview?.assessed.some((a) => a.id === id && a.status === "excluded")
			? null
			: t(globallyExcluded(id) ? "launch.accountExcludedEverywhere" : "launch.accountExcludedHere");

	const selectedAccount: AgentAccount | null = keepsProjectLogin || autoSelected
		? null
		: (kindState.accounts.find((a) => a.id === effectiveSelectedId) ?? null);
	// With managed accounts, the project's pin gets its own row and the system row is ~/.claude:
	// picking the system login explicitly overrides the pin.
	const projectPinDir = kind === "claude" ? (projectLogin?.configDir ?? null) : null;
	const pinnedDir = state.claude.accounts.length === 0 ? projectPinDir : null;
	const projectPinLabel = projectPinDir ? t("settings.accountsProjectLogin", { dir: shortClaudeConfigDir(projectPinDir) }) : null;
	// An account pick the launcher runs exactly like "no pick" (same folder, same project env) folds into
	// the project row. A project env the pick drops (Bedrock, an API key, a model) keeps both rows.
	const projectBackend = projectPinDir ? (launches?.none.backend ?? null) : null;
	const pickLaunch = (account: AgentAccount) => (isLocal && projectPinDir ? launches?.accounts[account.id] : undefined);
	const projectAccount = resume || !launches ? null : (state.claude.accounts.find((a) => sameClaudeLaunch(pickLaunch(a), launches.none)) ?? null);
	const fallbackIdentity =
		kind === "claude"
			? (pinnedDir ? (projectLogin?.identity ?? null) : state.claude.systemIdentity)
			: kind === "codex" ? state.codex.currentIdentity : null;
	const systemLoginLabel = pinnedDir
		? t("settings.accountsProjectLogin", { dir: shortClaudeConfigDir(pinnedDir) })
		: t("settings.accountsDefaultLogin", { dir: state.claude.systemConfigDir });
	const fallbackLabel =
		kind === "claude"
			? systemLoginLabel
			: kind === "omp"
				? t("settings.accountsOmpDefaultLogin")
				: kind === "pi"
					? t("settings.accountsPiDefaultLogin")
					: kind === "agy"
						? t("settings.accountsAgyDefaultLogin")
						: t("settings.accountsUnmanaged");
	const accountLabel = keepsProjectLogin
		? (projectLogin?.identity?.email ?? projectPinLabel ?? fallbackLabel)
		: selectedAccount ? selectedAccount.label : (fallbackIdentity?.email ?? fallbackLabel);
	const activeLabel = !autoSelected
		? accountLabel
		: !preview
			? t("launch.accountAuto")
			: preview.picked
				? t("launch.accountAutoPill", { label: preview.label ?? "" })
				: t("launch.accountAutoPillNone");
	// Only the picked account's name is private; "Auto ·" stays readable in streamer mode.
	const autoPillParts =
		autoSelected && preview?.picked ? (t("launch.accountAutoPill", { label: "\u0000" }).split("\u0000") as [string, string?]) : null;
	const workspaceIdNeeded = codexWorkspaceIdNeeded(state);
	const workspaceLabel = (identity: AgentAccountIdentity | null): string | null => {
		if (kind !== "codex") return null;
		const workspace = identity?.organization ?? (workspaceIdNeeded(identity) ? shortCodexWorkspaceId(identity) : null);
		return workspace ? t("settings.accountsWorkspace", { id: workspace }) : null;
	};

	// Join the rate-limit report to a row's account: null accountId = the
	// provider's system login. API profiles have no OAuth limit windows.
	// agy readings are matched by the login's email, not by account id; the system login has no email here.
	const usageFor = (accountId: string | null, isApi = false, configDir: string | null = null, email: string | null = null): RowUsage | null => {
		if (!report || isApi || isAgentDirAccountKind(kind)) return null;
		if (kind === "agy" && !email) return null;
		const snap = kind === "agy" ? findAgySnapshotByEmail(report, email) : findRateLimitSnapshot(report, kind, accountId, configDir);
		if (!snap) return { snap: null, state: "none" };
		if (isUnlimitedRateLimitSnapshot(snap)) return { snap, state: "unlimited" };
		if (!hasReportedLimits(snap)) return { snap, state: "unreported" };
		const agyFamily = kind === "agy" ? agyQuotaFamily(model) : undefined;
		return { snap, state: snap.windows.length > 0 || snap.monthlyCredits ? "used" : "none", agyFamily };
	};

	const rows: PopoverRow[] = [];
	// Auto earns its row once there are two logins to balance — or while it is the
	// choice, so a selected state never vanishes from the list.
	// Auto never overrides a project's own folder, so a pinned launch has nothing to route.
	const projectPinHolds = isLocal && kind === "claude" && !!state && !!projectLogin?.configDir && state.claude.accounts.length > 0;
	if (routable && !projectPinHolds && (autoSelected || autoCandidateTotal(preview) >= 2)) {
		rows.push({
			key: "auto",
			label: t("launch.accountAuto"),
			labelPrivate: false,
			sub: null,
			planLabel: null,
			workspaceLabel: null,
			isApi: false,
			isActive: autoSelected,
			usage: null,
			notePrivate: !!preview?.picked,
			note: preview ? `${preview.label && preview.picked ? `${preview.label} · ` : ""}${autoReasonText(t, preview.reason)}` : t("launch.accountAutoHint"),
			onSelect: isLocal
				? () => handleSelectLocal(AUTO_ACCOUNT_ID)
				: () => handleSelectGlobal(kind, AUTO_ACCOUNT_ID),
		});
	}
	if (isLocal && projectPinDir && state.claude.accounts.length > 0) {
		const accountUsage = projectAccount ? usageFor(projectAccount.id) : null;
		const projectUsage = accountUsage && accountUsage.state !== "none" ? accountUsage : usageFor(null, false, projectPinDir);
		rows.push({
			key: "project",
			label: projectPinLabel ?? "",
			sub: projectLogin?.identity?.email ?? null,
			planLabel: identityBadge(projectLogin?.identity ?? null),
			workspaceLabel: null,
			isApi: false,
			isActive: keepsProjectLogin || (!!projectAccount && isRowActive(projectAccount.id)),
			usage: projectUsage,
			note: projectBackend ? t(PROJECT_BACKEND_NOTE[projectBackend]) : null,
			onSelect: () => handleSelectLocal(undefined),
		});
	}
	// System-login row: selectable for BOTH kinds in local mode (codex now has a
	// real system-login fallback); in the global switcher it stays claude-only
	// selectable, and codex renders an informational "unmanaged" row.
	if (kind !== "codex" || isLocal) {
		rows.push({
			key: "system",
			label: fallbackLabel,
			sub: fallbackIdentity?.email ?? null,
			planLabel: identityBadge(fallbackIdentity),
			workspaceLabel: workspaceLabel(fallbackIdentity),
			isApi: false,
			isActive: isRowActive(null),
			usage: usageFor(null, false, kind === "claude" ? pinnedDir : null),
			note: excludedNote(null),
			onSelect: isLocal
				? () => handleSelectLocal(null)
				: () => handleSelectGlobal(kind, null),
		});
		// Global mode, codex, nothing managed selected: the row is informational, and
		// it renders even with no readable ~/.codex identity — an empty popover would
		// be the one state that tells the user nothing at all.
	} else if (kindState.activeId === null) {
		rows.push({
			key: "unmanaged",
			label: t("settings.accountsUnmanaged"),
			sub: state.codex.currentIdentity?.email ?? null,
			planLabel: identityBadge(state.codex.currentIdentity),
			workspaceLabel: workspaceLabel(state.codex.currentIdentity),
			isApi: false,
			isActive: true,
			usage: usageFor(null),
			onSelect: null,
		});
	}
	// In a project with its own Claude folder, say where each account's session will run.
	const folderNote = (account: AgentAccount): string | null => {
		const launch = pickLaunch(account);
		if (!launch) return null;
		return launch.projectFolder ? t("launch.accountRunsInProjectFolder") : t("launch.accountRunsInOwnFolder");
	};
	for (const account of kindState.accounts) {
		if (account.id === projectAccount?.id) continue;
		rows.push({
			key: account.id,
			label: account.label,
			sub: account.auth === "api" ? apiHost(account.api) : (account.identity?.email ?? null),
			planLabel: account.auth === "api" ? null : identityBadge(account.identity),
			workspaceLabel: workspaceLabel(account.identity),
			isApi: account.auth === "api",
			isActive: isRowActive(account.id),
			usage: usageFor(account.id, account.auth === "api", null, account.identity?.email ?? null),
			note: [folderNote(account), excludedNote(account.id)].filter(Boolean).join(" · ") || null,
			onSelect: isLocal
				? () => handleSelectLocal(account.id)
				: () => handleSelectGlobal(kind, account.id),
		});
	}

	return (
		<>
			<button
				ref={buttonRef}
				type="button"
				data-testid="agent-account-trigger"
				aria-haspopup="menu"
				aria-expanded={anchor !== null}
				onClick={() => setAnchor(buttonRef.current?.getBoundingClientRect() ?? null)}
				className="mt-1 flex items-center gap-1 max-w-full text-micro text-fg-3 hover:text-fg transition-colors"
				title={t("launch.accountSwitcherTooltip")}
			>
				<span
					aria-hidden
					className="text-xs leading-none shrink-0"
					style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
				>
					{"\u{F0004}"}
				</span>
				{autoPillParts ? (
					<span title={activeLabel} className="truncate">
						{autoPillParts[0]}
						<span className="streamer-private">{preview?.label}</span>
						{autoPillParts[1]}
					</span>
				) : (
					<span title={activeLabel} className={`truncate ${autoSelected ? "" : "streamer-private"}`}>
						{activeLabel}
					</span>
				)}
				{selectedAccount?.auth === "api" ? (
					<span className="text-fg-3 text-micro px-1 py-px bg-raised rounded shrink-0">API</span>
				) : null}
				<span
					aria-hidden
					className="text-micro leading-none shrink-0 text-fg-muted"
					style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
				>
					{"\u{F0140}"}
				</span>
			</button>
			{anchor ? (
				<SwitcherPopover
					anchor={anchor}
					rows={rows}
					busy={busy}
					hint={isLocal ? t("launch.accountForLaunchHint") : t("settings.accountsNewSessionsHint")}
					title={isLocal ? t("launch.accountForLaunchTitle") : t("launch.accountActiveTitle")}
					subtitle={subtitle ?? (isLocal ? t("launch.accountForLaunchSubtitle") : t("launch.accountGlobalSubtitle"))}
					// In the settings surfaces (global mode) the link costs nothing — the
					// user is already in Settings, so it just scrolls them to Accounts.
					onAddAccount={onAddAccount ?? (isLocal ? null : openAgentAccountSettings)}
					onClose={closePopover}
					triggerRef={buttonRef}
				/>
			) : null}
		</>
	);
}
