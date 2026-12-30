import type { Dev3Mode } from "../../shared/dev3-agent";
import type { HarnessContextBudgets } from "../../shared/harness-context-budget";
import { HarnessPermissions } from "./HarnessPermissions";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { defaultEffortOf, type HarnessAccountStatus, type HarnessComposerChoice, type HarnessModelRef, type HarnessThinkingLevel } from "../../shared/harness-conversation";
import type { HarnessSignIn } from "../../shared/harness-accounts";
import type { AgentRateLimitsReport } from "../../shared/rate-limits";
import { bedrockModelRegion, withoutRegionName } from "../../shared/agent-live-models";
import { useT } from "../i18n";
import { bedrockGeoLabel } from "../utils/bedrock-geo";
import { overlayKit, usePopover } from "../ui-kit/usePopover";
import { formatTokens } from "./composer-commands";
import { effortLabelKey } from "./effort-labels";
import { EffortSlider } from "./EffortSlider";
import { mustPickModel, nextModelOf } from "./effort-step";
import type { CarriedEffort } from "./account-switch";
import { contextLimitsSummary, HarnessContextLimits, type SaveContextLimits } from "./HarnessContextLimits";
import HarnessModelList from "./HarnessModelList";
import { useHarnessSignIn } from "./use-harness-sign-in";
import { ACCOUNT_SLOT, HarnessAccountRow, HarnessRouteList, HarnessUnroutedNotes, moveRadioFocus, withAccount } from "./HarnessRoutes";
import type { AccountModelList } from "./model-lists";
import { accountOrdinal, type CurrentRoute, directRoute, lonelyEntry, modelEntries, modelKey, modelsForSignIn, type ModelScope, type ModelEntry, type ModelRoute, onePerRegionModel, quickEntries, regionEntries, routeOf, supersededKeys, unroutedAccounts } from "./model-routes";
import { POPOVER_TOUCH_TARGET } from "./touch-target";
import { CoordinatorAutonomyMenu, CoordinatorAutonomyRow, useCoordinatorAutonomy } from "./CoordinatorAutonomy";
import { ChatTextSizeControl } from "./ChatTextSizeControl";
import HarnessAccountName from "./HarnessAccountName";
import { HarnessAccountIdentity, HarnessAccountLimits } from "./HarnessAccountCard";
import { HarnessIcon } from "./HarnessIcon";
import { McpSettingsRow } from "./McpSettingsRow";
import { SubagentRolesModal } from "./SubagentRolesModal";
import { SubagentRolesRow } from "./SubagentRolesRow";

/** What a `/model`, `/thinking` or the Context tab asks the chip to open on; `n` changes on every ask. */
export interface SettingsChipOpen {
	view: "main" | "model" | "context" | "route" | "autonomy";
	focus?: "effort" | "account";
	/** The model to choose an account for, with `view: "route"`. */
	entry?: ModelEntry;
	n: number;
}

/** A model picked that needs an account chosen before anything is saved. */
interface PendingPick {
	entry: ModelEntry;
	/** "Account default": picking the chat's own route goes back to it instead of naming the model. */
	asDefault: boolean;
	/** Where Back leads. */
	from: "main" | "model";
}

/** A Bedrock model is one row in whatever region it stands: a new region changes the row in place. */
const rowKey = (row: ModelEntry): string => bedrockModelRegion(row.option)?.base ?? row.key;

/** Keeps rows where they were first shown since the panel opened: a list that arrives late only adds below, never under a click. */
function useSteadyRows(rows: readonly ModelEntry[], known: readonly ModelEntry[], opens: number, keep: boolean): ModelEntry[] {
	const seen = useRef<{ opens: number; keys: string[] }>({ opens: -1, keys: [] });
	if (seen.current.opens !== opens) seen.current = { opens, keys: [] };
	const { keys } = seen.current;
	for (const row of rows) if (!keys.includes(rowKey(row))) keys.push(rowKey(row));
	const byKey = new Map<string, ModelEntry>();
	for (const row of keep ? [...rows, ...known] : rows) if (!byKey.has(rowKey(row))) byKey.set(rowKey(row), row);
	return keys.flatMap((key) => byKey.get(key) ?? []);
}

interface HarnessSettingsChipProps {
	mode?: Dev3Mode;
	foreignCode?: boolean;
	onMode: (mode: Dev3Mode) => Promise<void>;
	account: { id: string; label: string | null; named?: "auto" | "user"; status?: HarnessAccountStatus; signIns?: HarnessSignIn[] } | null;
	/** Null while the conversation's account cannot run a turn: the panel then offers only another account. */
	choice: HarnessComposerChoice | null;
	/** Every dev3 harness account with the models it is known to serve, the conversation's own included. */
	lists: readonly AccountModelList[];
	/** What is left on the subscriptions; null until read. */
	limits: AgentRateLimitsReport | null;
	/** Takes an account and its model for the next messages, together; resolves with the effort it had to change, rejects with nothing changed. */
	onRoute: (route: ModelRoute) => Promise<CarriedEffort["change"]>;
	/** Back to the model the conversation's account starts on. */
	onDefaultModel: () => void;
	/** A turn runs: a change applies from the next message. */
	running: boolean;
	disabled: boolean;
	/** Each open reads the lists again. */
	onOpen: () => void;
	onThinkingLevel: (level: HarnessThinkingLevel | null) => void;
	/** The token limits in force; without them, or without `onContextBudget`, the row that edits them is absent. */
	contextBudgets?: HarnessContextBudgets;
	/** What the context holds now; null when not known. */
	contextTokens?: number | null;
	onContextBudget?: SaveContextLimits;
	/** The chat whose subagent roles the panel leads to; without it the row is absent. */
	chat?: { projectId: string; taskId: string };
	/** A coordinator's primary chat: the panel holds what it decides itself. */
	coordinator?: boolean;
	open: SettingsChipOpen | null;
	triggerClassName?: string;
}

/**
 * The composer's settings control (H8 item 5): the chip names the model and its effort; its popover holds the models of
 * every account, the accounts that serve the current one (`chat-model-first-picker` decision), the effort slider, the
 * permissions and the chat's text size. The usage has its own meter.
 */
function HarnessSettingsChip({ mode, foreignCode, onMode, account, choice, lists, limits, onRoute, onDefaultModel, running, disabled, onOpen, onThinkingLevel, contextBudgets, contextTokens = null, onContextBudget, chat, coordinator, open, triggerClassName = "" }: HarnessSettingsChipProps) {
	const t = useT();
	const [view, setView] = useState<SettingsChipOpen["view"] | "accounts">("main");
	const [scope, setScope] = useState<ModelScope | null>(null);
	const filterFrom = useRef<"main" | "model">("main");
	const filterRef = useRef<HTMLButtonElement>(null);
	const viewRef = useRef(view);
	viewRef.current = view;
	const [pendingPick, setPendingPick] = useState<PendingPick | null>(null);
	const [query, setQuery] = useState("");
	/** What the next open shows, set by a command; a plain click opens the main view. */
	const pendingRef = useRef<Omit<SettingsChipOpen, "n"> | null>(null);
	const effortRef = useRef<HTMLDivElement>(null);
	const panelId = useId();
	const focusOn = (target: SettingsChipOpen["focus"]) => requestAnimationFrame(() => (target === "effort" ? effortRef.current : target === "account" ? panelRef.current?.querySelector<HTMLElement>(`[aria-labelledby="${panelId}-account"] [tabindex="0"]`) : null)?.focus());
	/** The limits were asked for: focus moves to them once they render, which can wait for the model list. */
	const limitsAsked = useRef(false);
	/** How many times it opened: the MCP row counts the servers again. */
	const [opens, setOpens] = useState(0);
	/** What the last account switch had to change, said until the panel closes or another switch. */
	const [switched, setSwitched] = useState<{ effort: CarriedEffort["change"]; route: ModelRoute } | null>(null);
	const [switching, setSwitching] = useState(false);
	const [rolesOpen, setRolesOpen] = useState(false);
	const autonomy = useCoordinatorAutonomy(coordinator ? opens : 0);
	const signIn = useHarnessSignIn();
	// A settings panel, not a menu: its buttons drill in, go back or set a value, and the panel stays open.
	const { triggerRef, panelRef } = usePopover({
		haspopup: "dialog",
		onOpen: () => {
			const pending = pendingRef.current;
			pendingRef.current = null;
			setScope(null);
			setView(pending?.view ?? "main");
			setPendingPick(pending?.entry ? { entry: pending.entry, asDefault: false, from: "main" } : null);
			setQuery("");
			setSwitched(null);
			setOpens((count) => count + 1);
			onOpen();
			limitsAsked.current = pending?.view === "context";
			if (!pending || (pending.view === "main" && !pending.focus)) {
				requestAnimationFrame(() => {
					if (document.activeElement === filterRef.current) panelRef.current?.querySelector<HTMLElement>(`[aria-labelledby="${panelId}-model"] [tabindex="0"]`)?.focus();
				});
			} else if (!limitsAsked.current) focusOn(pending.focus);
		},
	});

	// Opens on a new command only: a chip that mounts again later must not pop its panel open by itself.
	const seenOpen = useRef(open?.n);
	useEffect(() => {
		if (!open || open.n === seenOpen.current) return;
		seenOpen.current = open.n;
		if (triggerRef.current?.getAttribute("aria-expanded") === "true") {
			setScope(null);
			setView(open.view);
			setPendingPick(open.entry ? { entry: open.entry, asDefault: false, from: "main" } : null);
			limitsAsked.current = open.view === "context";
			if (!limitsAsked.current) focusOn(open.focus);
		} else {
			pendingRef.current = { view: open.view, focus: open.focus, entry: open.entry };
			triggerRef.current?.click();
		}
	}, [open?.n]);
	// The kit caps the panel at the height it measured when placing it: anything that grows the content places it again.
	useEffect(() => overlayKit().scheduleReposition(), [view, lists, choice, running, mode, foreignCode, switched, autonomy.view]);

	const own = lists.find((list) => list.account.id === account?.id);
	const models = own?.models ?? null;
	const modelsFailed = own?.status === "failed";
	const next = nextModelOf(choice, models, lists.map((list) => list.account));
	const mustPick = mustPickModel(choice, models);
	const modelName = !choice
		? t("harness.modelChoose")
		: choice.model
			? (next?.name ?? `${choice.model.provider}/${choice.model.id}`)
			: next
				? next.name || `${next.provider}/${next.id}`
				: t(mustPick ? "harness.modelChoose" : "harness.modelDefault");
	const levels = next?.thinkingLevels ?? [];
	// Only a level the model has: a saved one it lacks runs as its default.
	const effortLevel = choice?.thinkingLevel && levels.includes(choice.thinkingLevel) ? choice.thinkingLevel : null;
	const effort = effortLevel ? t(effortLabelKey(effortLevel)) : null;
	const chipLabel = effort ? t("harness.settingsLabelEffort", { model: modelName, effort }) : t("harness.settingsLabel", { model: modelName });

	const accounts = useMemo(() => lists.map((list) => list.account), [lists]);
	// Everything below is kept between renders: the composer renders the chip on every keystroke, and a list holds hundreds of models.
	const current = useMemo((): CurrentRoute | null => (choice ? { accountId: choice.accountId, model: next ?? choice.model } : null), [choice, next]);
	const known = useMemo(() => modelEntries(lists, current), [lists, current]);
	// A current model its list lacks (still loading, failed, or gone) keeps its own row, so the setting never vanishes.
	const currentEntry = useMemo((): ModelEntry | null => {
		if (!current?.model) return null;
		const listed = known.find((entry) => entry.key === modelKey(current.model as HarnessModelRef));
		const stored = { ...current.model, name: modelName };
		if (!own) return listed ?? null;
		if (!listed) return lonelyEntry(own.account, stored);
		return listed.routes.some((route) => route.account.id === own.account.id) ? listed : { ...listed, routes: [routeOf(own.account, stored), ...listed.routes] };
	}, [known, own, current, modelName]);
	const entries = useMemo(() => {
		if (!currentEntry) return known;
		return known.some((entry) => entry.key === currentEntry.key) ? known.map((entry) => (entry.key === currentEntry.key ? currentEntry : entry)) : [currentEntry, ...known];
	}, [known, currentEntry]);
	const currentRoute = currentEntry?.routes.find((route) => route.account.id === current?.accountId && route.option.provider === current?.model?.provider) ?? null;
	const visibleLists = useMemo(() => scope ? modelsForSignIn(lists, scope) : lists, [lists, scope]);
	const showsCurrent = !scope || (scope.accountId === current?.accountId && scope.provider === current.model?.provider);
	const visibleEntries = useMemo(() => {
		if (!scope) return entries;
		const scoped = modelEntries(visibleLists, current);
		const active = visibleLists[0]?.account;
		if (active && showsCurrent && current?.model && !scoped.some((entry) => entry.key === currentEntry?.key)) {
			scoped.unshift(lonelyEntry(active, { ...current.model, name: modelName }));
		}
		return scoped;
	}, [scope, entries, visibleLists, current, currentEntry, showsCurrent, modelName]);
	const regions = useMemo(() => regionEntries(entries, currentEntry), [entries, currentEntry]);
	const rows = useMemo(() => onePerRegionModel(entries, currentEntry, account?.id ?? null), [entries, currentEntry, account?.id]);
	const filteredRows = useMemo(() => scope ? onePerRegionModel(visibleEntries, currentEntry, scope.accountId) : rows, [scope, visibleEntries, currentEntry, rows]);
	const allRows = useSteadyRows(filteredRows, filteredRows, opens, false);
	const quick = useMemo(() => quickEntries(onePerRegionModel(known, currentEntry, account?.id ?? null), account?.id ?? null), [known, currentEntry, account?.id]);
	const isCurrentRow = (entry: ModelEntry) => !!currentEntry && rowKey(entry) === rowKey(currentEntry);
	const quickRows = quick.map((entry) => (currentEntry && isCurrentRow(entry) ? currentEntry : entry));
	// A row that left the quick ones comes from the grouped rows, so it stays in the chat's region.
	const shortlist = useSteadyRows(currentEntry && !quick.some(isCurrentRow) ? [...quickRows, currentEntry] : quickRows, rows, opens, true);
	const superseded = supersededKeys(shortlist);
	const anyChecked = shortlist.some((entry) => entry.key === currentEntry?.key);

	const asks = (entry: ModelEntry) => directRoute(entry, current) === null;
	const askAccount = (entry: ModelEntry, from: PendingPick["from"], asDefault = false) => {
		setPendingPick({ entry, asDefault, from });
		setView("route");
	};
	/** True when it was saved at once; else the account view opened and nothing is saved yet. */
	const choose = (entry: ModelEntry, from: PendingPick["from"], asDefault = false): boolean => {
		if (switching) return false;
		const route = directRoute(entry, current);
		if (!route) {
			askAccount(entry, from, asDefault);
			return false;
		}
		setSwitched(null);
		// The composer names a failure under the box; nothing changed.
		if (asDefault) onDefaultModel();
		else onRoute(route).catch(() => {});
		return true;
	};
	const pickRoute = async (route: ModelRoute, asDefault = false) => {
		if (switching) return;
		const moves = route.account.id !== account?.id;
		setSwitching(true);
		setSwitched(null);
		try {
			if (asDefault && !moves) onDefaultModel();
			else {
				const effort = await onRoute(route);
				if (moves) setSwitched({ effort, route });
			}
			if (viewRef.current === "route") backToMain("model");
		} catch {
			// The composer names the failure under the box; the panel stays where the pick was made.
		} finally {
			setSwitching(false);
		}
	};

	// Focus returns to the control that opened the list: the picked row may not exist yet, or may be gone (review 2719 B1).
	const backToMain = (row: "model" | "context" | "autonomy") => {
		setPendingPick(null);
		setScope(null);
		setView("main");
		requestAnimationFrame(() => panelRef.current?.querySelector<HTMLElement>(`[data-settings-row="${row}"]`)?.focus());
	};
	const backFromRoute = () => {
		if (pendingPick?.from !== "model") return backToMain("model");
		setPendingPick(null);
		setView("model");
	};
	// The view itself takes focus, no button in it: an Enter still held down from the model row must not pick an account.
	const drillRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (view === "route" || view === "autonomy" || view === "accounts") drillRef.current?.focus();
	}, [view, pendingPick]);
	/**
	 * A view behind a row: Escape goes back to the settings, as Back does; capture runs before the kit's close. Focusable,
	 * because WebKit focuses no clicked button: focus would leave the view, and Escape with it.
	 */
	const drillIn = (back: () => void, content: ReactNode) => (
		<div
			ref={drillRef}
			tabIndex={-1}
			className="outline-none"
			onKeyDownCapture={(e) => {
				if (e.key !== "Escape") return;
				e.preventDefault();
				e.stopPropagation();
				back();
			}}
		>
			<button type="button" data-popover-keep-open onClick={back} className={POPOVER_TOUCH_TARGET} data-testid="harness-settings-back">
				<span aria-hidden>‹</span> {t("harness.settingsBack")}
			</button>
			{content}
		</div>
	);
	const routeRank = useRef<{ opens: number; keys: string[] }>({ opens: -1, keys: [] });
	const inOrder = (list: readonly ModelRoute[]): ModelRoute[] => {
		if (routeRank.current.opens !== opens) routeRank.current = { opens, keys: [] };
		const { keys } = routeRank.current;
		for (const route of list) if (!keys.includes(route.key)) keys.push(route.key);
		return [...list].sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key));
	};
	const routes = inOrder(currentEntry?.routes ?? []);
	// As the lists stand now; a typed model no list holds keeps the one route it was typed for.
	const stepRegion = pendingPick && bedrockModelRegion(pendingPick.entry.option);
	const stepEntry = pendingPick && (visibleEntries.find((entry) => entry.key === pendingPick.entry.key) ?? null);
	const typedRoute = pendingPick?.entry.routes.length === 1 && pendingPick.entry.typed ? pendingPick.entry.routes : [];
	const stepRoutes = inOrder(stepEntry?.routes ?? typedRoute);
	const lead = models?.find((model) => model.isDefault);
	const leadEntry = lead && entries.find((entry) => entry.key === modelKey(lead));
	// An account whose models are known but hold no default has nothing to go back to.
	const accountDefault = !choice || (models?.length && !lead)
		? null
		: {
				label: lead ? t("harness.modelDefaultNamed", { model: lead.name || `${lead.provider}/${lead.id}` }) : t("harness.modelDefault"),
				asks: !!leadEntry && asks(leadEntry),
				pick: () => {
					if (leadEntry) return void (choose(leadEntry, "model", true) && backToMain("model"));
					onDefaultModel();
					backToMain("model");
				},
			};
	const signIns = accounts.flatMap((item) => item.signedIn ? (item.signIns ?? []).map((signIn) => ({ item, signIn })) : []);
	const browse = (filter: ModelScope | null) => {
		setScope(filter);
		setQuery("");
		setView("model");
	};
	// Only the model list holds a filter: the settings show every account's models.
	const backFromAccounts = () => {
		if (filterFrom.current === "main") setScope(null);
		setView(filterFrom.current);
		requestAnimationFrame(() => filterRef.current?.focus());
	};
	// To the accounts the filter was picked from, and from there to the settings, never back into this list.
	const backFromModels = () => {
		if (!scope) return backToMain("model");
		filterFrom.current = "main";
		setView("accounts");
	};
	const scopedAccount = visibleLists[0]?.account;
	const accountFilter = (signIns.length > 1 || scope) && (
		<button ref={filterRef} type="button" data-popover-keep-open onClick={() => {
				filterFrom.current = view === "model" ? "model" : "main";
				setView("accounts");
			}} className={POPOVER_TOUCH_TARGET} data-testid="harness-model-filter">
			<span className="shrink-0 text-fg-2">{t("harness.filterLabel")}</span>
			<span className="ms-auto min-w-0 truncate text-fg">
				{scope && scopedAccount ? <HarnessAccountName account={scopedAccount} provider={scope.provider} ordinal={accountOrdinal(accounts, scopedAccount, scope.provider)} /> : t(scope ? "harness.accountUnavailable" : "harness.allAccounts")}
			</span>
			<span aria-hidden className="w-3 shrink-0 text-center text-fg-2">›</span>
		</button>
	);
	const inForce = <HarnessIcon name="check-check" className="ms-auto size-3 shrink-0 text-accent" />;
	const limitsModel = next?.context && contextBudgets && onContextBudget ? { ...next, context: next.context } : null;
	const openLimits = () => {
		limitsAsked.current = true;
		setView("context");
	};
	const limitsShown = view === "context" && limitsModel !== null;
	useEffect(() => {
		if (!limitsShown || !limitsAsked.current) return;
		limitsAsked.current = false;
		panelRef.current?.querySelector<HTMLElement>('[data-testid="harness-settings-back"]')?.focus();
	}, [limitsShown, opens]);

	return (
		<>
			<button
				ref={triggerRef}
				type="button"
				disabled={disabled}
				aria-label={chipLabel}
				aria-controls={panelId}
				data-popover-edge="[data-composer-card]"
				className={`flex min-w-0 max-w-[18rem] items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ${triggerClassName}`}
				data-testid="harness-settings-chip"
			>
				<span className="truncate text-fg">{modelName}</span>
				{/* On a phone the model's name gets the room; the effort stays in the button's name and its panel. */}
				{effort && <span className="shrink-0 text-fg-2 [@container(max-width:28rem)]:hidden">· {effort}</span>}
				<svg viewBox="0 0 16 16" aria-hidden="true" className="size-3 shrink-0 text-fg-2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
					<path d="M6 3.5 10.5 8 6 12.5" />
				</svg>
			</button>
			<div ref={panelRef} id={panelId} role="dialog" aria-label={t("harness.settings")} className="popover w-[22.5rem]" data-testid="harness-settings">
				{view === "context" && limitsModel && contextBudgets && onContextBudget ? (
					drillIn(() => backToMain("context"), <HarnessContextLimits budgets={contextBudgets} model={limitsModel} contextTokens={contextTokens} running={running} onSave={onContextBudget} />)
				) : view === "autonomy" && chat && coordinator ? (
					drillIn(() => backToMain("autonomy"), <CoordinatorAutonomyMenu autonomy={autonomy} projectId={chat.projectId} />)
				) : view === "route" && pendingPick ? (
					drillIn(
						backFromRoute,
						<div data-testid="harness-route-step">
							<div className="popover-title !whitespace-normal" id={`${panelId}-route`}>{t("harness.routeChoose", { model: stepRegion?.geo ? `${withoutRegionName(pendingPick.entry.label)} · ${bedrockGeoLabel(stepRegion.geo)}` : pendingPick.entry.label })}</div>
							{stepRoutes.length > 0 ? (
								<HarnessRouteList
									routes={stepRoutes}
									accounts={accounts}
									checkedKey={pendingPick.asDefault || !choice?.model ? null : (currentRoute?.key ?? null)}
									busy={switching}
									labelledBy={`${panelId}-route`}
									limits={limits}
									onPick={(route) => void pickRoute(route, pendingPick.asDefault)}
								/>
							) : (
								<p className="px-2.5 py-2 text-xs text-fg-2">{t("harness.routesNone")}</p>
							)}
							{stepRoutes.some((route) => route.option.catalogOnly) && <p className="px-2.5 py-1 text-xs text-fg-2 text-pretty" data-testid="harness-route-catalog-note">{t("harness.routeCatalogNote")}</p>}
							<HarnessUnroutedNotes accounts={accounts} unrouted={unroutedAccounts(visibleLists, { ...pendingPick.entry, routes: stepRoutes }, null)} model={{ label: pendingPick.entry.label, provider: pendingPick.entry.option.provider }} onSignIn={signIn.open} />
						</div>,
					)
				) : view === "accounts" ? (
					drillIn(backFromAccounts, <>
						<div className="popover-title">{t("harness.filterModels")}</div>
						<button type="button" aria-current={!scope} data-popover-keep-open className={POPOVER_TOUCH_TARGET} onClick={() => browse(null)}>{t("harness.allAccounts")}{!scope && inForce}</button>
						{signIns.map(({ item, signIn }) => {
							const chosen = scope?.accountId === item.id && scope.provider === signIn.provider && scope.type === signIn.type;
							return <button key={`${item.id}/${signIn.provider}`} type="button" aria-current={chosen} data-popover-keep-open className={POPOVER_TOUCH_TARGET}
								onClick={() => browse({ accountId: item.id, provider: signIn.provider, type: signIn.type })}>
								<span className="flex min-w-0 flex-1 flex-col gap-1 text-start text-xs">
									<HarnessAccountIdentity account={item} signIns={[signIn]} provider={signIn.provider} ordinal={accountOrdinal(accounts, item, signIn.provider)} />
									<HarnessAccountLimits report={limits} accountId={item.id} signIn={signIn} />
								</span>
								{chosen ? inForce : <span aria-hidden className="ms-auto w-3 shrink-0 text-center text-fg-2">›</span>}
							</button>;
						})}
					</>)
				) : view === "model" ? (
					drillIn(
						backFromModels,
						<>{accountFilter}<HarnessModelList
							entries={allRows}
							currentKey={(scope ? showsCurrent : choice?.model) ? (currentEntry?.key ?? null) : null}
							accountDefault={scope ? null : accountDefault}
							asks={asks}
							onPick={(entry) => choose(entry, "model") && backToMain("model")}
							onTyped={!scope && own && choice ? (model) => choose({ ...lonelyEntry(own.account, { ...model, name: `${model.provider}/${model.id}` }), typed: true }, "model") && backToMain("model") : undefined}
							query={query}
							onQuery={setQuery}
							onCancel={() => backToMain("model")}
							empty={t((scope ? visibleLists[0]?.status === "failed" : modelsFailed) ? "harness.modelsFailed" : visibleLists.some((list) => list.account.signedIn && list.status === "loading") ? "harness.modelsLoading" : "harness.noModels")}
						>
							<HarnessUnroutedNotes accounts={accounts} unrouted={unroutedAccounts(visibleLists, null, null)} onSignIn={signIn.open} />
						</HarnessModelList></>,
					)
				) : (
					<div className="flex flex-col">
						{accountFilter}
						<div className="popover-title" id={`${panelId}-model`}>{t("harness.model")}</div>
						<div role="radiogroup" aria-labelledby={`${panelId}-model`} onKeyDownCapture={moveRadioFocus} data-testid="harness-model-shortlist">
							{shortlist.map((entry, index) => {
								const checked = entry.key === currentEntry?.key;
								return (
									<button
										key={entry.key}
										type="button"
										role="radio"
										aria-checked={checked}
										tabIndex={checked || (!anyChecked && index === 0) ? 0 : -1}
										data-popover-keep-open
										onClick={() => !checked && choose(entry, "main")}
										className={`!min-h-[34px] !py-1.5 ${POPOVER_TOUCH_TARGET}`}
									>
										<span className={`min-w-0 truncate ${checked ? "font-medium text-fg" : "text-fg-2"}`}>
											{entry.label}
											{entry.hint && <span className="text-xs font-normal text-fg-muted"> · {entry.hint}</span>}
										</span>
										<span className="ms-auto flex shrink-0 items-center gap-2 text-xs tabular-nums text-fg-2">
											{superseded.has(entry.key) ? t("harness.modelOlder") : entry.option.contextWindow ? t("harness.modelWindow", { tokens: formatTokens(entry.option.contextWindow) }) : null}
											{!checked && asks(entry) ? <span aria-hidden className="w-3 text-center">›</span> : <HarnessIcon name="check-check" className={`size-3 shrink-0 text-accent ${checked ? "" : "invisible"}`} />}
										</span>
									</button>
								);
							})}
						</div>
						{choice && !models && (
							<p className="px-2.5 pb-1 pt-0.5 text-xs text-fg-2" data-testid="harness-models-status">
								{t(modelsFailed ? "harness.modelsFailed" : "harness.modelsLoading")}
							</p>
						)}
						<button type="button" data-popover-keep-open data-settings-row="model" onClick={() => setView("model")} className={`!min-h-[34px] !py-1.5 ${POPOVER_TOUCH_TARGET}`} data-testid="harness-settings-model">
							<span className="text-fg-2">{t("harness.allModels")}</span>
							<span className="ms-auto flex shrink-0 items-center gap-2 text-xs tabular-nums text-fg-2">
								{rows.length > shortlist.length ? rows.length : null}
								<span aria-hidden className="w-3 text-center">›</span>
							</span>
						</button>
						{/* Any account still read or unreadable may add models above, whatever the chat runs now. */}
						<HarnessUnroutedNotes accounts={accounts} unrouted={unroutedAccounts(lists, null, null)} onSignIn={signIn.open} />
						{regions.length > 0 && (
							<>
								<hr />
								<div className="popover-title" id={`${panelId}-region`}>{t("launch.modelRegion")}</div>
								<div role="radiogroup" aria-labelledby={`${panelId}-region`} onKeyDownCapture={moveRadioFocus} className="flex flex-wrap gap-1 px-2.5 pb-1" data-testid="harness-model-region">
									{regions.map(({ geo, entry }) => {
										const checked = entry.key === currentEntry?.key;
										return (
											<button key={entry.key} type="button" role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1} data-popover-keep-open disabled={switching} onClick={() => !checked && choose(entry, "main")} className={`!w-auto !min-h-[28px] !px-2 !py-1 text-xs ${checked ? "!bg-accent/15 font-medium text-accent" : "text-fg-2"} ${POPOVER_TOUCH_TARGET}`}>
												{bedrockGeoLabel(geo)}
											</button>
										);
									})}
								</div>
							</>
						)}
						{account?.label != null && (
							<>
								<hr />
								<div className="popover-title" id={`${panelId}-account`}>{t("harness.account")}</div>
								{currentEntry ? (
									<HarnessRouteList routes={routes} accounts={accounts} checkedKey={currentRoute?.key ?? null} busy={switching} labelledBy={`${panelId}-account`} limits={limits} onPick={(route) => void pickRoute(route)} />
								) : (
									<div role="radiogroup" aria-labelledby={`${panelId}-account`} data-testid="harness-account-list">
										<HarnessAccountRow
											account={{ ...account, label: account.label, signedIn: !!choice }}
											route={null}
											ordinal={own ? accountOrdinal(accounts, own.account) : null}
											checked
											focusable
											busy={false}
											problem={account.status === "removed" ? t("harness.accountRowRemoved") : account.status === "not-harness" ? t("harness.accountRowForeign") : account.status === "signed-out" ? t("harness.accountRowSignedOut") : null}
										/>
									</div>
								)}
								{switched && (
									<div role="status" className="px-2.5 pb-1 pt-0.5 text-xs text-fg-2 text-pretty" data-testid="harness-account-switched">
										{switched.effort
											? switched.effort.to
												? t("harness.accountEffortClamped", { from: t(effortLabelKey(switched.effort.from)), to: t(effortLabelKey(switched.effort.to)) })
												: t("harness.accountEffortNone", { from: t(effortLabelKey(switched.effort.from)) })
											: withAccount(t("harness.accountSwitched", { account: ACCOUNT_SLOT }), <HarnessAccountName account={switched.route.account} provider={switched.route.option.provider} ordinal={accountOrdinal(accounts, switched.route.account, switched.route.option.provider)} />)}
									</div>
								)}
							</>
						)}
						{currentEntry && <HarnessUnroutedNotes accounts={accounts} unrouted={{ loading: [], unknown: [], without: unroutedAccounts(lists, currentEntry, account?.id ?? null).without }} model={{ label: currentEntry.label, provider: currentEntry.option.provider }} onSignIn={signIn.open} />}
						{choice && (
							<>
						{next && levels.length > 1 && (
							<>
								<hr />
								<EffortSlider levels={levels} value={effortLevel} fallback={defaultEffortOf(next, choice?.effortDefaults)} onChange={(level) => onThinkingLevel(level)} titleId={`${panelId}-effort`} sliderRef={effortRef} />
							</>
						)}
						{next && levels.length <= 1 && (
							<div ref={effortRef} tabIndex={-1} className="px-2.5 pb-1 pt-2 text-xs text-fg-2 outline-none" data-testid="harness-effort-none">
								{t("harness.effortNone")}
							</div>
						)}
						{limitsModel && contextBudgets && (
							<>
								<hr />
								<button type="button" data-popover-keep-open data-settings-row="context" onClick={openLimits} className={`!min-h-[34px] !py-1.5 ${POPOVER_TOUCH_TARGET}`} data-testid="harness-settings-context">
									<span className="shrink-0 text-fg">{t("harness.limits")}</span>
									<span className="ms-auto flex min-w-0 items-center gap-2 text-xs tabular-nums text-fg-2">
										<span className="min-w-0 truncate">
											{contextBudgets.chat ? t("harness.limitsRowOwn", { limits: contextLimitsSummary(t, contextBudgets, limitsModel.context) }) : contextLimitsSummary(t, contextBudgets, limitsModel.context)}
										</span>
										<span aria-hidden className="w-3 shrink-0 text-center">›</span>
									</span>
								</button>
							</>
						)}
							</>
						)}
						{chat && (
							<>
								<hr />
								{coordinator && <CoordinatorAutonomyRow autonomy={autonomy} projectId={chat.projectId} onOpen={() => setView("autonomy")} />}
								<SubagentRolesRow {...chat} opens={opens} onOpen={() => setRolesOpen(true)} />
							</>
						)}
						{running && <p className="px-2.5 pb-1 text-xs leading-normal text-fg-2 text-pretty">{t("harness.settingsNextMessage")}</p>}
						{mode && <>
							<hr />
							<HarnessPermissions mode={mode} foreignCode={foreignCode} onMode={onMode} />
						</>}
						<hr />
					<McpSettingsRow opens={opens} />
					{/* How this device shows every dev3 chat, not a setting of the task: last, and it applies at once. */}
						<hr />
						<ChatTextSizeControl />
					</div>
				)}
			</div>
			{signIn.modal}
			{chat && rolesOpen && (
				<SubagentRolesModal
					{...chat}
					chatModel={next ?? null}
					chatModels={models}
					onClose={() => {
						setRolesOpen(false);
						requestAnimationFrame(() => triggerRef.current?.focus());
					}}
				/>
			)}
		</>
	);
}

export default HarnessSettingsChip;
