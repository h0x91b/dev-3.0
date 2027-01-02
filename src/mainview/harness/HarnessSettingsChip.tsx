import type { Dev3Mode } from "../../shared/dev3-agent";
import type { HarnessContextBudgets } from "../../shared/harness-context-budget";
import { HarnessPermissions } from "./HarnessPermissions";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { defaultEffortOf, type HarnessAccountStatus, type HarnessComposerChoice, type HarnessThinkingLevel } from "../../shared/harness-conversation";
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
import { ACCOUNT_SLOT, HarnessRouteList, HarnessUnroutedNotes, moveRadioFocus, withAccount } from "./HarnessRoutes";
import type { AccountModelList } from "./model-lists";
import { accountChoices, accountOrdinal, type CurrentRoute, directRoute, lonelyEntry, modelEntries, modelKey, modelsForSignIn, type ModelScope, rowAcrossRegions, type ModelEntry, type ModelRoute, onePerRegionModel, onlyOnApiKey, quickEntries, regionEntries, sameScope, scopeOf, supersededKeys, unroutedAccounts, usableRoutes } from "./model-routes";
import { POPOVER_TOUCH_TARGET } from "./touch-target";
import type { TaskSubscription } from "../../shared/provider-subscriptions";
import { isSubscriptionSignIn, providerFamily } from "../../shared/harness-accounts";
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
	/** Lists the models of all accounts, not only the chat's own. */
	everyAccount?: boolean;
	n: number;
}

/** A model picked that needs an account chosen before anything is saved. */
interface PendingPick {
	entry: ModelEntry;
	/** Where Back leads. */
	from: "main" | "model";
	/** Picked as a model, not as one region of it. */
	anyRegion?: boolean;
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
	onRoute: (route: ModelRoute, bySettings?: boolean) => Promise<CarriedEffort["change"]>;
	/** How the account was chosen, and the switch between Auto and this very account. */
	payer?: { mode: TaskSubscription["mode"]; onAuto: () => Promise<void>; onKeep: () => Promise<void> };
	/** No model was ever picked: a pick here takes only the model, and its provider's setting says who runs it. */
	needsModel?: boolean;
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
 * The composer's settings control (H8 item 5): the chip names the model and its effort; its popover holds the account,
 * that account's models (`account-first-then-its-models` decision), the effort slider, the permissions and the chat's text size. The usage has its own meter.
 */
function HarnessSettingsChip({ mode, foreignCode, onMode, account, choice, lists, limits, onRoute, payer, needsModel, onDefaultModel, running, disabled, onOpen, onThinkingLevel, contextBudgets, contextTokens = null, onContextBudget, chat, coordinator, open, triggerClassName = "" }: HarnessSettingsChipProps) {
	const t = useT();
	const [view, setView] = useState<SettingsChipOpen["view"] | "accounts">("main");
	/** Whose models are listed: null is the chat's own account. Looking around saves nothing. */
	const [browsed, setBrowsed] = useState<ModelScope | "all" | null>(null);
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
	const focusOn = (target: SettingsChipOpen["focus"]) => requestAnimationFrame(() => (target === "effort" ? effortRef.current : target === "account" ? filterRef.current : null)?.focus());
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
			setBrowsed(pending?.everyAccount ? "all" : null);
			setView(pending?.view ?? "main");
			setPendingPick(pending?.entry ? { entry: pending.entry, from: "main" } : null);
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
			setBrowsed(open.everyAccount ? "all" : null);
			setView(open.view);
			setPendingPick(open.entry ? { entry: open.entry, from: "main" } : null);
			limitsAsked.current = open.view === "context";
			if (!limitsAsked.current) focusOn(open.focus);
		} else {
			pendingRef.current = { view: open.view, focus: open.focus, entry: open.entry, everyAccount: open.everyAccount };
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
	const modelName = !choice || needsModel
		? t("harness.modelChoose")
		: choice.model
			? (next?.name ?? `${choice.model.provider}/${choice.model.id}`)
			: next
				? next.name || `${next.provider}/${next.id}`
				: t(mustPick ? "harness.modelChoose" : "harness.modelDefault");
	const levels = next?.thinkingLevels ?? [];
	// Only a level the model has: a saved one it lacks runs as its default.
	const effortLevel = choice?.thinkingLevel && levels.includes(choice.thinkingLevel) ? choice.thinkingLevel : null;
	const effort = effortLevel && !needsModel ? t(effortLabelKey(effortLevel)) : null;
	const chipLabel = effort ? t("harness.settingsLabelEffort", { model: modelName, effort }) : t("harness.settingsLabel", { model: modelName });

	const accounts = useMemo(() => lists.map((list) => list.account), [lists]);
	// Everything below is kept between renders: the composer renders the chip on every keystroke, and a list holds hundreds of models.
	const current = useMemo((): CurrentRoute | null => (choice ? { accountId: choice.accountId, model: next ?? choice.model } : null), [choice, next]);
	const ownScope = useMemo(() => (own && current ? scopeOf(own.account, current.model?.provider) : null), [own, current]);
	const scope = browsed === "all" ? null : (browsed ?? ownScope);
	const showsCurrent = !scope || sameScope(scope, ownScope);
	// A current model its list lacks (still loading, failed, or gone) keeps its own row, so the setting never vanishes.
	const currentEntry = useMemo((): ModelEntry | null => {
		if (!current?.model) return null;
		const stored = { ...current.model, name: modelName };
		const listed = modelEntries(ownScope ? modelsForSignIn(lists, ownScope) : lists, current).find((entry) => entry.key === modelKey(stored));
		return listed ?? (own ? lonelyEntry(own.account, stored) : null);
	}, [lists, own, ownScope, current, modelName]);
	const currentRoute = currentEntry?.routes.find((route) => route.account.id === current?.accountId && route.option.provider === current?.model?.provider) ?? null;
	const visibleLists = useMemo(() => scope ? modelsForSignIn(lists, scope) : lists, [lists, scope]);
	const known = useMemo(() => modelEntries(visibleLists, current), [visibleLists, current]);
	const entries = useMemo(() => {
		if (!currentEntry || !showsCurrent) return known;
		if (!known.some((entry) => entry.key === currentEntry.key)) return [currentEntry, ...known];
		if (!own?.account.signedIn || own.status === "ready") return known;
		// Its own list cannot say yet, so the chat's account stays a way to run the current model beside the ones that answered.
		return known.map((entry) => entry.key === currentEntry.key && !entry.routes.some((route) => route.account.id === own.account.id) ? { ...entry, routes: [...currentEntry.routes, ...entry.routes] } : entry);
	}, [known, own, currentEntry, showsCurrent]);
	const regions = useMemo(() => regionEntries(entries, currentEntry), [entries, currentEntry]);
	const listedFor = scope?.accountId ?? account?.id ?? null;
	const rows = useMemo(() => onePerRegionModel(entries, currentEntry, listedFor), [entries, currentEntry, listedFor]);
	const allRows = useSteadyRows(rows, rows, opens, false);
	const quick = useMemo(() => quickEntries(onePerRegionModel(known, currentEntry, listedFor), listedFor), [known, currentEntry, listedFor]);
	const isCurrentRow = (entry: ModelEntry) => !!currentEntry && rowKey(entry) === rowKey(currentEntry);
	const quickRows = quick.map((entry) => (currentEntry && isCurrentRow(entry) ? currentEntry : entry));
	// A row that left the quick ones comes from the grouped rows, so it stays in the chat's region.
	const shortlist = useSteadyRows(currentEntry && !quick.some(isCurrentRow) ? [...quickRows, currentEntry] : quickRows, rows, opens, true);
	const superseded = supersededKeys(shortlist);
	const anyChecked = shortlist.some((entry) => entry.key === currentEntry?.key);

	/** A model of a provider this chat does not run on yet takes what the chat keeps for that provider: only its subscription, and only until an account is browsed by hand. */
	const bySetting = (entry: ModelEntry): ModelRoute | null => {
		if (scope || (!needsModel && (!current?.model || providerFamily(current.model.provider) === providerFamily(entry.option.provider)))) return null;
		return usableRoutes(entry).find((route) => route.billing === "subscription") ?? null;
	};
	/** Under one account the pick is final. Across all of them only a model that a single one can run is. */
	const finalRoute = (entry: ModelEntry, anyRegion = true): ModelRoute | null => {
		if (scope) return entry.routes.find((route) => route.account.id === scope.accountId) ?? null;
		const set = bySetting(entry);
		if (set) return set;
		const routes = usableRoutes((anyRegion && rowAcrossRegions(entries, entry)) || entry);
		return routes.length === 1 && !lists.some((list) => list.account.signedIn && list.status === "loading") ? routes[0] : null;
	};
	const asks = (entry: ModelEntry) => finalRoute(entry) === null;
	/** True when it was saved at once; else the account view opened and nothing is saved yet. */
	const choose = (entry: ModelEntry, from: PendingPick["from"], anyRegion = true, route = finalRoute(entry, anyRegion)): boolean => {
		if (switching) return false;
		if (!route) {
			setPendingPick({ entry, from, anyRegion });
			setView("route");
			return false;
		}
		void pickRoute(route, route === bySetting(entry));
		return true;
	};
	/** A typed provider/id runs on the chat's own account, and asks first when another sign-in would pay. */
	const chooseTyped = (entry: ModelEntry) => choose({ ...entry, typed: true }, "model", false, directRoute(entry, current));
	const pickRoute = async (route: ModelRoute, bySettings = false) => {
		if (switching) return;
		const moves = route.account.id !== account?.id || (!!currentRoute && route.billing !== currentRoute.billing);
		setSwitching(true);
		setSwitched(null);
		try {
			const effort = await onRoute(route, bySettings);
			if (moves && !bySettings) setSwitched({ effort, route });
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
		setBrowsed(null);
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
	// As the lists stand now; a typed model no list holds keeps the one route it was typed for.
	const stepEntry = pendingPick && (pendingPick.anyRegion ? rowAcrossRegions(entries, pendingPick.entry) : (entries.find((entry) => entry.key === pendingPick.entry.key) ?? null));
	const spansRegions = new Set(stepEntry?.routes.map(({ option }) => bedrockModelRegion(option)?.geo)).size > 1;
	const stepRegion = pendingPick && bedrockModelRegion((stepEntry ?? pendingPick.entry).option);
	const typedRoute = pendingPick?.entry.routes.length === 1 && pendingPick.entry.typed ? pendingPick.entry.routes : [];
	const stepRoutes = inOrder(stepEntry?.routes ?? typedRoute);
	const lead = models?.find((model) => model.isDefault);
	// An account whose models are known but hold no default has nothing to go back to.
	const listsDefault = scope ? scope.accountId === choice?.accountId && (lead ? lead.provider === scope.provider : sameScope(scope, ownScope) && (!choice.model || own?.account.signIns?.length === 1)) : !ownScope;
	const accountDefault = !choice || !listsDefault || (models?.length && !lead)
		? null
		: {
				inForce: showsCurrent && !choice.model,
				label: lead ? t("harness.modelDefaultNamed", { model: lead.name || `${lead.provider}/${lead.id}` }) : t("harness.modelDefault"),
				pick: () => {
					onDefaultModel();
					backToMain("model");
				},
			};
	const choices = accountChoices(accounts);
	const browse = (next: ModelScope | "all") => {
		setBrowsed(next);
		setQuery("");
		setView("model");
	};
	// Only the model list looks around: the settings show the chat's own account.
	const backFromAccounts = () => {
		if (filterFrom.current === "main") setBrowsed(null);
		setView(filterFrom.current);
		requestAnimationFrame(() => filterRef.current?.focus());
	};
	// To the accounts the list was picked from, and from there to the settings, never back into this list.
	const backFromModels = () => {
		if (!browsed) return backToMain("model");
		filterFrom.current = "main";
		setView("accounts");
	};
	const scopedAccount = scope ? accounts.find((item) => item.id === scope.accountId) : undefined;
	const scopedSignIn = scope && scopedAccount?.signIns?.find((signIn) => signIn.provider === scope.provider && signIn.type === scope.type);
	const accountProblem = account?.status === "removed" ? t("harness.accountRowRemoved") : account?.status === "not-harness" ? t("harness.accountRowForeign") : account?.status === "signed-out" ? t("harness.accountRowSignedOut") : null;
	// With no model and an unread list, which sign-in pays is a guess: the account goes by all of them.
	const unsure = !browsed && !current?.model && !models;
	const listedAccount = browsed === "all" ? t("harness.allAccounts")
		: scope ? (scopedAccount && scopedSignIn ? (
			<>
				<HarnessAccountIdentity account={scopedAccount} signIns={unsure ? (scopedAccount.signIns ?? []) : [scopedSignIn]} provider={unsure ? undefined : scope.provider} ordinal={accountOrdinal(accounts, scopedAccount, unsure ? null : scope.provider)} />
				{view === "main" && (!unsure || scopedAccount.signIns?.length === 1) && <HarnessAccountLimits report={limits} accountId={scopedAccount.id} signIn={scopedSignIn} />}
			</>
		) : t("harness.accountUnavailable"))
		: account?.label != null ? <HarnessAccountIdentity account={{ ...account, label: account.label }} signIns={account.signIns ?? []} /> : t("launch.dev3AccountChoose");
	const accountButton = (
		<button ref={filterRef} type="button" data-popover-keep-open id={`${panelId}-account-button`} aria-labelledby={`${panelId}-account ${panelId}-account-button`} onClick={() => {
				filterFrom.current = view === "model" ? "model" : "main";
				setView("accounts");
			}} className={POPOVER_TOUCH_TARGET} data-testid="harness-account-button">
			<span className="flex min-w-0 flex-1 flex-col gap-1 text-start text-xs">{listedAccount}</span>
			<span className="ms-auto flex shrink-0 items-center gap-2 text-xs text-fg-2">
				{view === "main" && accountProblem}
				<span aria-hidden className="w-3 text-center">›</span>
			</span>
		</button>
	);
	const accountSection = <><div className="popover-title" id={`${panelId}-account`}>{t("harness.account")}</div>{accountButton}</>;
	const hasOther = payer?.mode === "auto" || choices.some(({ scope: each }) => isSubscriptionSignIn(each.provider, each.type) && !!scope && providerFamily(each.provider) === providerFamily(scope.provider));
	const payerNote = payer && choice && (
		<div className="flex items-center gap-2 px-2.5 pb-1 text-xs text-fg-2" data-testid="harness-account-mode" data-mode={payer.mode}>
			<span className="min-w-0 flex-1 text-pretty">{t(payer.mode === "auto" ? "harness.payerAuto" : payer.mode === "key" ? "harness.payerKey" : "harness.payerPicked")}</span>
			{hasOther && (
				<button type="button" data-popover-keep-open disabled={switching} className={`!w-auto shrink-0 !px-2 !text-xs !font-medium !text-accent ${POPOVER_TOUCH_TARGET}`} onClick={() => {
					setSwitching(true);
					// The composer says why it failed, under the box.
					void (payer.mode === "auto" ? payer.onKeep() : payer.onAuto()).catch(() => {}).finally(() => setSwitching(false));
				}}>{t(payer.mode === "auto" ? "harness.payerKeep" : "harness.payerToAuto")}</button>
			)}
		</div>
	);
	const switchedNote = switched && (
		<div role="status" className="px-2.5 pb-1 pt-0.5 text-xs text-fg-2 text-pretty" data-testid="harness-account-switched">
			{switched.effort
				? switched.effort.to
					? t("harness.accountEffortClamped", { from: t(effortLabelKey(switched.effort.from)), to: t(effortLabelKey(switched.effort.to)) })
					: t("harness.accountEffortNone", { from: t(effortLabelKey(switched.effort.from)) })
				: withAccount(t("harness.accountSwitched", { account: ACCOUNT_SLOT }), <HarnessAccountName account={switched.route.account} provider={switched.route.option.provider} ordinal={accountOrdinal(accounts, switched.route.account, switched.route.option.provider)} />)}
		</div>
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
							<div className="popover-title !whitespace-normal" id={`${panelId}-route`}>{t("harness.routeChoose", { model: spansRegions ? withoutRegionName(pendingPick.entry.label) : stepRegion?.geo ? `${withoutRegionName(pendingPick.entry.label)} · ${bedrockGeoLabel(stepRegion.geo)}` : pendingPick.entry.label })}</div>
							{stepRoutes.length > 0 ? (
								<HarnessRouteList
									routes={stepRoutes}
									accounts={accounts}
									checkedKey={choice?.model ? (currentRoute?.key ?? null) : null}
									busy={switching}
									labelledBy={`${panelId}-route`}
									limits={limits}
									onPick={(route) => void pickRoute(route)}
								/>
							) : (
								<p className="px-2.5 py-2 text-xs text-fg-2">{t("harness.routesNone")}</p>
							)}
							{stepRoutes.some((route) => route.option.catalogOnly) && <p className="px-2.5 py-1 text-xs text-fg-2 text-pretty" data-testid="harness-route-catalog-note">{t("harness.routeCatalogNote")}</p>}
							<HarnessUnroutedNotes accounts={accounts} unrouted={unroutedAccounts(visibleLists, { ...pendingPick.entry, routes: stepRoutes })} />
						</div>,
					)
				) : view === "accounts" ? (
					drillIn(backFromAccounts, <>
						<div className="popover-title">{t("launch.dev3AccountChoose")}</div>
						{choices.map(({ account: item, signIn: way, scope: own }) => {
							const chosen = sameScope(scope, own);
							return <button key={`${item.id}/${way.provider}/${way.type}`} type="button" aria-current={chosen} data-popover-keep-open className={POPOVER_TOUCH_TARGET} onClick={() => browse(own)}>
								<span className="flex min-w-0 flex-1 flex-col gap-1 text-start text-xs">
									<HarnessAccountIdentity account={item} signIns={[way]} provider={way.provider} ordinal={accountOrdinal(accounts, item, way.provider)} />
									<HarnessAccountLimits report={limits} accountId={item.id} signIn={way} />
								</span>
								{chosen ? inForce : <span aria-hidden className="ms-auto w-3 shrink-0 text-center text-fg-2">›</span>}
							</button>;
						})}
						{choices.length > 1 && <button type="button" aria-current={browsed === "all"} data-popover-keep-open className={POPOVER_TOUCH_TARGET} onClick={() => browse("all")}>
							{t("harness.allAccounts")}{browsed === "all" ? inForce : <span aria-hidden className="ms-auto w-3 shrink-0 text-center text-fg-2">›</span>}
						</button>}
						{accounts.filter((item) => !item.signedIn).map((item) => (
							<button key={item.id} type="button" className={POPOVER_TOUCH_TARGET} onClick={() => signIn.open(item)} data-testid="harness-account-sign-in">
								<span className="min-w-0 flex-1 text-start text-xs"><HarnessAccountIdentity account={item} signIns={[]} ordinal={accountOrdinal(accounts, item)} /></span>
								<span className="ms-auto shrink-0 text-xs font-medium text-accent">{t("launch.dev3SignIn")}</span>
							</button>
						))}
						<hr />
						<button type="button" className={`!text-xs !text-accent ${POPOVER_TOUCH_TARGET}`} onClick={() => signIn.open(null)}>{t(accounts.length > 0 ? "launch.accountAddAnother" : "settings.accountsAdd")}</button>
					</>)
				) : view === "model" ? (
					drillIn(
						backFromModels,
						<>{accountSection}<HarnessModelList
							entries={allRows}
							currentKey={showsCurrent && (choice?.model || !accountDefault) ? (currentEntry?.key ?? null) : null}
							accountDefault={accountDefault}
							asks={asks}
							marksApiKey={!scope}
							onPick={(entry) => {
								const inForceNow = showsCurrent && !!choice?.model && entry.key === currentEntry?.key && finalRoute(entry)?.account.id === own?.account.id;
								if (inForceNow || choose(entry, "model")) backToMain("model");
							}}
							onTyped={showsCurrent && own && choice ? (model) => chooseTyped(lonelyEntry(own.account, { ...model, name: `${model.provider}/${model.id}` })) && backToMain("model") : undefined}
							query={query}
							onQuery={setQuery}
							onCancel={() => backToMain("model")}
							empty={t((scope ? visibleLists[0]?.status === "failed" : modelsFailed) ? "harness.modelsFailed" : visibleLists.some((list) => list.account.signedIn && list.status === "loading") ? "harness.modelsLoading" : "harness.noModels")}
						>
							<HarnessUnroutedNotes accounts={accounts} unrouted={unroutedAccounts(visibleLists, null)} />
							{scopedAccount && <button type="button" className={`!text-xs !text-accent ${POPOVER_TOUCH_TARGET}`} onClick={() => signIn.open(scopedAccount)} data-testid="harness-connect-provider">{t("harnessAccounts.connectProvider")}</button>}
						</HarnessModelList></>,
					)
				) : (
					<div className="flex flex-col">
						{accountSection}
						{payerNote}
						{switchedNote}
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
										{!scope && onlyOnApiKey(entry) && <span className="shrink-0 rounded bg-raised px-1 py-px text-micro text-fg-3">API</span>}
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
						<HarnessUnroutedNotes accounts={accounts} unrouted={unroutedAccounts(visibleLists, null)} />
						{regions.length > 0 && (
							<>
								<hr />
								<div className="popover-title" id={`${panelId}-region`}>{t("launch.modelRegion")}</div>
								<div role="radiogroup" aria-labelledby={`${panelId}-region`} onKeyDownCapture={moveRadioFocus} className="flex flex-wrap gap-1 px-2.5 pb-1" data-testid="harness-model-region">
									{regions.map(({ geo, entry }) => {
										const checked = entry.key === currentEntry?.key;
										return (
											<button key={entry.key} type="button" role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1} data-popover-keep-open disabled={switching} onClick={() => !checked && choose(entry, "main", false)} className={`!w-auto !min-h-[28px] !px-2 !py-1 text-xs ${checked ? "!bg-accent/15 font-medium text-accent" : "text-fg-2"} ${POPOVER_TOUCH_TARGET}`}>
												{bedrockGeoLabel(geo)}
											</button>
										);
									})}
								</div>
							</>
						)}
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
