import { isAutoAccountId, isRoutableAccountKind, type AgentAccountKind } from "../../shared/agent-accounts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentCheckResult, AgentConfiguration, CodingAgent, FavoriteAgentConfig } from "../../shared/types";
import { isFavorite, type FavoriteEffort } from "../../shared/favorites";
import { useT } from "../i18n";
import { OPEN_SETTINGS_SECTION_EVENT } from "../state";
import { toast } from "../toast";
import AgentAccountIndicator, { agentAccountKindFor, dev3LaunchAccount, useHarnessAccounts, useHarnessSignIn } from "./AgentAccountIndicator";
import { DEV3_AGENT_ID, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK, applyLaunchRestrictions, parseDev3ConfigId } from "../../shared/dev3-agent";
import { clampEffort, isHarnessThinkingLevel, sameModelOn, type HarnessThinkingLevel } from "../../shared/harness-conversation";
import { harnessAccountForProvider } from "../../shared/harness-accounts";
import { effortLabelKey } from "../harness/effort-labels";
import FavoritesMenu, { StarGlyph } from "./FavoritesMenu";
import Select, { useAgentRenderOption } from "./Select";
import {
	buildPickerGroups,
	CONNECT_PROVIDER_VALUE,
	getModeLeafLabel,
	installedAgentsFirst,
	groupLabelForConfig,
	groupRequiresPxpipeProxy,
	lockedModelGroups,
	pickConfigForModelChange,
	providerCaptionForConfig,
	resolveFavoriteChips,
	prettifyModel,
	type PickerGroup,
} from "../utils/agentPicker";
import { useModelCatalog } from "../hooks/useModelCatalog";
import { useLiveModels, useLiveModelsByAgent } from "../hooks/useLiveModels";
import { findAgentConfig, liveModelConfigId, liveSelectorRef, parseLiveModelConfigId, withLiveModelConfigs, withSelectedLiveConfig } from "../../shared/agent-live-models";
import { useUnavailableModels, type UnavailableModelReason } from "../hooks/useUnavailableModels";
import {
	CLAUDE_ROLE_BUILTIN_MODEL,
	catalogForCurrentRevision,
	pendingPresetUpdates,
	type RecommendedModel,
} from "../../shared/recommended-models";
import { resolveModelRate } from "../../shared/agent-pricing";
import { randomUUID } from "../uuid";
import { api } from "../rpc";
import { agentBedrockProfiles, preselectBedrockProfile } from "../../shared/llm-provider";

/** Select value for the "None" row: Select needs a string, and no profile name is empty. */
const NO_AWS_PROFILE = "";
/** Select value for dev3's Default effort: stored as null, the account's own level. */
const DEFAULT_EFFORT = "__default_effort__";

/** Select value for the inherit row (`bedrockProfileInheritLabel`): stored as undefined. */
const INHERIT_AWS_PROFILE = "\u0000inherit";
import ConnectProviderModal from "./ConnectProviderModal";
import RecommendedUpdateModal from "./RecommendedUpdateModal";

/** Which account registry a pick draws from; dev3 has its own, which no base command names. */
function accountKindOf(agent: CodingAgent | undefined, configId: string | null): AgentAccountKind | "dev3" | null {
	if (!agent) return null;
	return agent.id === DEV3_AGENT_ID ? "dev3" : agentAccountKindFor(agent, configId);
}

export interface AgentConfigSelection {
	agentId: string | null;
	configId: string | null;
}

// The fields form a row from 34rem up. A *container* query, not a viewport
// breakpoint: the picker sizes to its dialog column, not to the window. Every
// occurrence is written out in full — Tailwind only scans literal classes.

// Model gets half again the width of its neighbours: its rows carry a caption
// (the provider, or a price and what it replaces) that the other two never have.
const FIELD_COLS_WITH_FAVORITES =
	"[@container_(min-width:34rem)]:grid-cols-[3.75rem_minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1fr)]";
const FIELD_COLS = "[@container_(min-width:34rem)]:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1fr)]";
const FIELD_COLS_WITHOUT_HARNESS = "[@container_(min-width:34rem)]:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]";

/** The picker's own field rails. */
export function pickerFieldsGridClass(withFavorites: boolean, withHarness = true): string {
	if (!withHarness) return `grid gap-3 grid-cols-1 ${FIELD_COLS_WITHOUT_HARNESS}`;
	return `grid gap-3 grid-cols-1 ${withFavorites ? FIELD_COLS_WITH_FAVORITES : FIELD_COLS}`;
}

/** Rails for a labels header a parent renders once above a list of pickers
 *  (`showLabels={false}`). Hidden while the fields stack — each picker shows its
 *  own labels there. */
export function pickerLabelsHeaderClass(withFavorites: boolean): string {
	return `hidden gap-3 [@container_(min-width:34rem)]:grid ${withFavorites ? FIELD_COLS_WITH_FAVORITES : FIELD_COLS}`;
}

/** Wrap that header so its container query matches the picker's: the header cell
 *  and the picker are the same width. */
export const PICKER_HEADER_CONTAINER_CLASS = "[container-type:inline-size]";

/** Round money the way a price list does: a rate under a dollar loses all its
 *  meaning at zero decimals, and one above it gains nothing from two. */
function formatRate(usdPerMillion: number): string {
	return `$${usdPerMillion < 1 ? usdPerMillion.toFixed(2) : usdPerMillion.toFixed(0)}`;
}

/** Caption under an offered model: what it costs and what it stands in for.
 *  Output tokens only — that is the rate that dominates an agent session, and
 *  two numbers in a dropdown row is one too many. */
function lockedCaption(model: RecommendedModel, t: ReturnType<typeof useT>): string | null {
	const rate = resolveModelRate(model.modelId);
	if (!rate) return null;
	return t("launch.lockedCaption", {
		price: formatRate(rate.output),
		// "Claude Opus 5" does not fit a dropdown that is one third of a launch
		// dialog wide, and the vendor is not the point — the slot is.
		builtin: prettifyModel(CLAUDE_ROLE_BUILTIN_MODEL[model.pricedAgainst]).replace(/^Claude /, ""),
	});
}

/** The reason shown for a flagged group: a known CLI floor wins, since it is
 *  the one cause dev3 can name for sure. */
function unavailableReasonForGroup(
	group: PickerGroup,
	reasons: ReadonlyMap<string, UnavailableModelReason> | null,
): UnavailableModelReason | undefined {
	const found = group.configs.flatMap((c) => (c.model ? [reasons?.get(c.model)] : [])).filter((r) => r != null);
	return found.find((r) => r.kind === "cli-too-old") ?? found[0];
}

/** Catalog absence is never captioned with a cause dev3 cannot know: an older
 *  CLI omits newer models, a current one omits retired ones (#2515). Only a
 *  known version floor names one. */
function unavailableModelCaption(reason: UnavailableModelReason, t: ReturnType<typeof useT>): string {
	return reason.kind === "cli-too-old" ? t("launch.modelNeedsCliUpdate") : t("launch.modelUnavailable");
}

function unavailableModelToast(reason: UnavailableModelReason, t: ReturnType<typeof useT>): string {
	return reason.kind === "cli-too-old"
		? t("launch.modelNeedsCliUpdateToast", { required: reason.required, installed: reason.installed })
		: t("launch.modelUnavailableToast");
}

/** The favorite the current pick came from, followed until the user picks something else. */
interface AppliedFavorite {
	agentId: string;
	selector: string;
	/** What it replaced, put back if the model list turns out not to have it. Null once there is nothing to undo. */
	replaced: {
		selection: AgentConfigSelection;
		accountId: string | null | undefined;
		bedrockProfile: string | null | undefined;
		thinkingLevel: HarnessThinkingLevel | null | undefined;
		favorite: AppliedFavorite | null;
	} | null;
}

/** A model selector without its provider, for a message. */
function selectorModelName(selector: string): string {
	return selector.split("/").pop() || selector;
}

interface AgentConfigPickerProps {
	foreignCode?: boolean;
	agents: CodingAgent[];
	agentId: string | null;
	configId: string | null;
	/** Fires with the full (agentId, configId) pair on any of the three fields
	 *  changing — the parent always gets a consistent selection to persist. */
	onChange: (next: AgentConfigSelection) => void;
	/** Availability results so the Provider dropdown can flag uninstalled agents. */
	agentAvailability?: AgentCheckResult[];
	/** Unique prefix for the three control ids (label htmlFor targets):
	 *  `${idPrefix}-harness` / `-model` / `-mode`. */
	idPrefix: string;
	/** The surface is sending its launch: a favorite still waiting on another account's list must not change it. */
	launching?: boolean;
	/** Classes for the picker's outer box (sizing inside the parent's own row).
	 *  The field rails themselves are owned by the picker. */
	className?: string;
	/** Render the per-field labels ("Favorites / Provider / Model / Mode").
	 *  Pass `false` when the parent shows them once above a list of pickers
	 *  (LaunchVariantsModal) — the labels then stay in the DOM as the controls'
	 *  accessible names and reappear when the fields stack, where no header
	 *  is shown. */
	showLabels?: boolean;
	/** Whether the experimental pxpipe token-saving proxy is enabled. When false
	 *  (the default), the gated Model group ("Fable 5 (cost trick)") is shown in
	 *  the Model dropdown but rendered disabled; clicking it nudges the user to
	 *  Settings. Every launch surface passes the live
	 *  `globalSettings.pxpipeProxyEnabled`. */
	pxpipeProxyEnabled?: boolean;
	/** Show the cross-provider "Favorites" leading column: a compact star trigger
	 *  (fills when the current combo is saved) that opens a popover to save the
	 *  current combo or apply/remove a saved one. Enabled only on the launch
	 *  surfaces (Launch/Retry, Spawn, Bug Hunters); the Settings default-agent
	 *  pickers leave it off. */
	showFavorites?: boolean;
	/** Show the Harness field. Off where the surface fixes the agent (Migrate to dev3). */
	showHarness?: boolean;
	/** Current favorites (from GlobalSettings). Only read when `showFavorites`. */
	favorites?: FavoriteAgentConfig[];
	/** Toggle a favorite (add or remove) for the given combo; `effort` is dev3's Effort row. The parent
	 *  persists via the `toggleFavoriteAgent` RPC and syncs its in-memory settings. */
	onToggleFavorite?: (agentId: string, configId: string, effort?: FavoriteEffort) => void;
	/** Per-launch managed account selection for the account pill under Provider:
	 *  `undefined` → the registry default; `null` → system login; string → account.
	 *  Only meaningful together with `onAccountChange` (spawn surfaces). */
	accountId?: string | null;
	/** When provided, the account pill becomes a LOCAL per-launch selector writing
	 *  here (spawn dialogs). When omitted the pill stays the global default
	 *  switcher (Settings surfaces). */
	onAccountChange?: (accountId: string | null | undefined) => void;
	/** What the "add another account" link in the account popover must do before
	 *  Settings opens — a launch dialog closes itself. Omitted → no link. */
	onAddAccount?: () => void;
	/** The project being launched into, so the account pill can show the login
	 *  the project pins via `CLAUDE_CONFIG_DIR`. Omitted on Settings surfaces. */
	projectId?: string;
	/** Per-launch AWS profile pick for a Bedrock agent (see LaunchVariant). The
	 *  row appears only with `onBedrockProfileChange` and an agent that lists
	 *  profiles; the picker seeds it with the project's remembered pick. */
	bedrockProfile?: string | null;
	onBedrockProfileChange?: (profile: string | null | undefined) => void;
	/** Offer an "inherit" row meaning undefined (a column agent follows the task's
	 *  pick). Set → the picker never seeds a remembered value. */
	bedrockProfileInheritLabel?: string;
	/** dev3's own harness: the effort the task starts on (see LaunchVariant). The row appears only with
	 *  `onThinkingLevelChange` and a picked model that offers a choice of levels. */
	thinkingLevel?: HarnessThinkingLevel | null;
	onThinkingLevelChange?: (level: HarnessThinkingLevel | null | undefined) => void;
	/** The task's own level: what the row starts on when the pick is undefined ("keep the task's"); else Default. */
	taskThinkingLevel?: HarnessThinkingLevel | null;
}

/** A favorite another dev3 account may serve (switchAccountFor): what to apply once that account's list confirms it. */
interface SwitchingFavorite {
	agentId: string;
	presetId: string;
	selector: string;
	effort: HarnessThinkingLevel | null;
}

/**
 * The Provider → Model → Mode launch picker — shared by every surface that
 * chooses an agent + configuration (Launch/Retry, Spawn Agent, Bug Hunters, and
 * the default-agent settings). Keeping it in one component is deliberate: the
 * flat-`configId` cascade decomposition lives in utils/agentPicker, and this is
 * the single UI that renders it, so new launch surfaces can't quietly drift back
 * to the old two-dropdown (Agent + Configuration) form.
 * See docs/ux/feature-plans/agent-picker-provider-model-mode.md.
 */
function AgentConfigPicker({
	foreignCode,
	agents,
	agentId,
	configId,
	onChange,
	agentAvailability = [],
	idPrefix,
	className = "",
	showLabels = true,
	pxpipeProxyEnabled = false,
	showFavorites = false,
	showHarness = true,
	favorites = [],
	onToggleFavorite,
	accountId,
	onAccountChange,
	onAddAccount,
	projectId,
	bedrockProfile,
	onBedrockProfileChange,
	bedrockProfileInheritLabel,
	thinkingLevel,
	onThinkingLevelChange,
	taskThinkingLevel,
	launching = false,
}: AgentConfigPickerProps) {
	const t = useT();
	const renderAgentOption = useAgentRenderOption(agentAvailability, t("settings.agentNotInstalled"));
	// Captions the Model options with who serves them, and decides whether the
	// open-source offers still have anything to teach. Null until it loads, and a
	// caption that is not there yet costs nothing.
	const [catalogVersion, setCatalogVersion] = useState(0);
	const catalog = useModelCatalog(catalogVersion);
	const [connectOpen, setConnectOpen] = useState(false);
	const [updateOpen, setUpdateOpen] = useState(false);
	// The answer is saved on the spot, but `agents` is a prop: a surface that
	// loaded it once would keep showing a notice the user has already dealt with.
	const [revisionAnswered, setRevisionAnswered] = useState(false);
	// Favorites popover (anchored to the leading star trigger). Per-picker so the
	// global list is never duplicated across variant rows (decision 125).
	// Escape closes the favorites menu before the surrounding modal: the menu is
	// portalled and registers itself in the overlay-layer stack, which dismisses
	// the innermost layer first (utils/overlay-layers.ts).
	const [favMenuOpen, setFavMenuOpen] = useState(false);
	const favCaretRef = useRef<HTMLButtonElement>(null);

	function handleGatedConfigClick(value: string) {
		// Three kinds of disabled row land here. An offered model is one click from
		// working, so it opens the flow that makes it work; a model the account
		// cannot select just explains itself; a pxpipe-gated preset needs a Settings
		// toggle, and the whole toast is the link to it.
		if (lockedByLabel.has(value)) {
			setConnectOpen(true);
			return;
		}
		const reason = unavailableByLabel.get(value);
		if (reason) {
			toast.info(unavailableModelToast(reason, t), { source: "settings" });
			return;
		}
		toast.info(t("pxpipe.disabledPresetToast"), {
			source: "settings",
			onClick: () =>
				window.dispatchEvent(
					new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, { detail: "proxy" }),
				),
		});
	}

	const storedAgent = agents.find((a) => a.id === agentId);
	const isDev3 = agentId === DEV3_AGENT_ID;
	// A dev3 favorite applied from another harness may need an account that serves its model, so the menu reads them too.
	// Kept once the menu was opened: a switch still waiting after it closes must see an account being removed.
	const favMenuOpened = useRef(false);
	if (favMenuOpen) favMenuOpened.current = true;
	const dev3FavoriteInMenu = showFavorites && favMenuOpened.current && favorites.some((f) => f.agentId === DEV3_AGENT_ID);
	const harnessAccounts = useHarnessAccounts(isDev3 || dev3FavoriteInMenu);
	const dev3Account = isDev3 ? dev3LaunchAccount(harnessAccounts, accountId) : null;
	const harnessSignIn = useHarnessSignIn();
	// Same guard as the launcher: a preset's baseCommandOverride decides the CLI.
	const awsProfiles = onBedrockProfileChange
		? agentBedrockProfiles(storedAgent, storedAgent && configId ? findAgentConfig(storedAgent, configId)?.baseCommandOverride : undefined)
		: [];
	const awsDefault = storedAgent?.llmProvider ? storedAgent.providerConfig?.[storedAgent.llmProvider]?.defaultProfile : undefined;
	// undefined until read; `{ profile: undefined }` = the project never picked.
	const [rememberedAws, setRememberedAws] = useState<{ profile: string | null | undefined } | null>(null);
	const wantsAwsPick = awsProfiles.length > 0;
	const inheritAws = bedrockProfileInheritLabel !== undefined;
	useEffect(() => {
		if (!wantsAwsPick || rememberedAws || inheritAws) return;
		if (!projectId) {
			setRememberedAws({ profile: undefined });
			return;
		}
		let alive = true;
		api.request.getRememberedBedrockProfile({ projectId })
			.then((res) => alive && setRememberedAws({ profile: res ? res.profile : undefined }))
			.catch(() => alive && setRememberedAws({ profile: undefined }));
		return () => {
			alive = false;
		};
	}, [wantsAwsPick, projectId, rememberedAws, inheritAws]);
	// Keep the variant's pick valid for the selected agent: cleared for an agent
	// with no profiles, seeded (remembered → default → None) when unset or stale.
	const awsPickValid =
		bedrockProfile === null ||
		(bedrockProfile === undefined && inheritAws) ||
		(!!bedrockProfile && awsProfiles.some((p) => p.name === bedrockProfile));
	const awsPickTarget = !onBedrockProfileChange
		? undefined
		: !wantsAwsPick
			? (bedrockProfile !== undefined ? "clear" : undefined)
			: awsPickValid
				? undefined
				: inheritAws
					? "clear"
					: rememberedAws
						? "seed"
						: undefined;
	useEffect(() => {
		if (awsPickTarget === "clear") onBedrockProfileChange?.(undefined);
		if (awsPickTarget === "seed") onBedrockProfileChange?.(preselectBedrockProfile(awsProfiles, awsDefault, rememberedAws?.profile));
		// eslint-disable-next-line react-hooks/exhaustive-deps -- fire once per transition
	}, [awsPickTarget, agentId]);
	// "auto" is a launch-time choice, not an account: catalogs are read for the
	// default until the launch resolves which login it really lands on.
	const catalogAccountId = isAutoAccountId(accountId) ? undefined : accountId;
	// Models the CLI reports for this account (omp, pi), offered as Model groups over
	// its model-free presets; a pick is a plain configId (see agent-live-models).
	const liveModels = useLiveModels(storedAgent, catalogAccountId);
	// A favorite waiting on another account's list (switchAccountFor) leaves the selection alone until that list
	// answers. Each wait takes a number: a newer one, a pick by hand or unmounting makes the old answer stale.
	const switchingFavorite = useRef(0);
	const cancelFavoriteSwitch = () => {
		switchingFavorite.current += 1;
	};
	useEffect(() => cancelFavoriteSwitch, []);
	const launchingNow = useRef(launching);
	launchingNow.current = launching;
	const answerAfterLaunch = useRef<(() => void) | null>(null);
	useEffect(() => {
		if (launching) return;
		answerAfterLaunch.current?.();
		answerAfterLaunch.current = null;
	}, [launching]);
	// Favorites on other harnesses' live models need those harnesses' lists too: for their names, and to check on apply.
	const otherLiveModels = useLiveModelsByAgent(
		showFavorites && favMenuOpen
			? agents.filter((a) => a !== storedAgent && favorites.some((f) => f.agentId === a.id && parseLiveModelConfigId(f.configId))).map((a) => a.id)
			: [],
	);
	const selectedAgent = storedAgent
		? withSelectedLiveConfig(liveModels ? withLiveModelConfigs(storedAgent, liveModels) : storedAgent, configId)
		: undefined;
	// A model the newly selected account does not serve falls back to the same
	// mode without a model. Only on a known list: loading/unknown keeps the pick.
	const livePick = configId ? parseLiveModelConfigId(configId) : null;
	const livePickGone = !!livePick && !!liveModels && !liveModels.some((m) => m.selector === livePick.selector);
	const modelPickedByHand = useRef(false);
	const appliedFavorite = useRef<AppliedFavorite | null>(null);
	const pickedFavorite =
		livePick && appliedFavorite.current?.agentId === agentId && appliedFavorite.current?.selector === livePick.selector
			? appliedFavorite.current
			: null;
	// dev3's Effort row: the levels of the picked model, as its account's worker lists them.
	const effortLevels = isDev3 && onThinkingLevelChange && livePick
		? (liveModels?.find((m) => m.selector === livePick.selector)?.thinkingLevels ?? []).filter(isHarnessThinkingLevel)
		: [];
	const wantsEffort = effortLevels.length > 1;
	// What the row shows is what the launch sends (review 2680 S1). A shown row stores its value: a level the model
	// lacks becomes the one pi would run, and "keep the task's" becomes the task's level, clamped the same way.
	// A pick for another agent or a listed model without levels is dropped, so the launch keeps the task's own.
	// No model picked yet (the account's default, or auto-pick still to come) says nothing about levels.
	const effortTarget = ((): HarnessThinkingLevel | null | undefined => {
		if (!onThinkingLevelChange) return thinkingLevel;
		if (!isDev3) return undefined;
		if (!livePick || liveModels === null) return thinkingLevel;
		// The effect below is about to resolve the favorite: its effort must survive until then.
		if (livePickGone && pickedFavorite) return thinkingLevel;
		if (!wantsEffort) return undefined;
		const shown = thinkingLevel === undefined ? (taskThinkingLevel ?? null) : thinkingLevel;
		return shown === null ? null : clampEffort(shown, effortLevels);
	})();
	useEffect(() => {
		if (effortTarget !== thinkingLevel) onThinkingLevelChange?.(effortTarget);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- runs until the stored pick matches the row
	}, [effortTarget, thinkingLevel]);
	useEffect(() => {
		if (!livePick || !liveModels) return;
		if (!livePickGone) {
			if (pickedFavorite) pickedFavorite.replaced = null;
			return;
		}
		if (!pickedFavorite) {
			onChange({ agentId, configId: livePick.presetId });
			return;
		}
		// The list arrived after the favorite was applied: the same rules as applying it on a loaded list.
		const wanted = liveSelectorRef(livePick.selector);
		const listed = wanted ? sameModelOn(liveModels, wanted) : undefined;
		if (listed) {
			appliedFavorite.current = { agentId: pickedFavorite.agentId, selector: listed.selector, replaced: null };
			onChange({ agentId, configId: liveModelConfigId(livePick.presetId, listed.selector) });
			return;
		}
		const { replaced } = pickedFavorite;
		const fav = { agentId: pickedFavorite.agentId, presetId: livePick.presetId, selector: livePick.selector, effort: thinkingLevel ?? null };
		// Only the click's own resolution looks at other accounts: a pick a list already confirmed (nothing to put back) is
		// not chased. Either way the pick goes back now, so nothing launches an unlisted model while another list loads.
		if (!(replaced && switchAccountFor(fav))) toast.info(t("launch.favoriteModelUnavailable", { model: selectorModelName(livePick.selector) }));
		restoreReplaced(replaced, { agentId, configId: livePick.presetId }, accountId);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- fire once per list and pick, not per render
	}, [liveModels, agentId, configId]);
	// dev3 marks its account's default; without one the user must pick, so nothing is picked for them.
	const leadingModel = isDev3 ? liveModels?.find((m) => m.isDefault) : liveModels?.[0];
	const mustPickModel = isDev3 && !!onAccountChange && !!liveModels?.length && !leadingModel && !livePick;
	// On a launch surface the newest model leads unless the user has picked a
	// model by hand or applied a favorite; Settings keeps whatever preset it stores.
	const autoPickPreset =
		onAccountChange && !modelPickedByHand.current && liveModels?.length && storedAgent && configId && !livePick
			? findAgentConfig(storedAgent, configId)
			: undefined;
	const autoPickTarget =
		autoPickPreset && !autoPickPreset.model && !autoPickPreset.modelRoles && leadingModel
			? liveModelConfigId(autoPickPreset.id, leadingModel.selector)
			: null;
	useEffect(() => {
		if (autoPickTarget) onChange({ agentId, configId: autoPickTarget });
		// eslint-disable-next-line react-hooks/exhaustive-deps -- fire once per target
	}, [autoPickTarget]);
	// Preset models the signed-in account cannot select (Codex/Cursor probe their
	// CLI's catalog; every other agent — and any failed probe — resolves to null,
	// which flags nothing). Passed the picker's account so the probe reads the same
	// account a launch would. See useUnavailableModels.
	const unavailableModels = useUnavailableModels(storedAgent, catalogAccountId);
	// Provider → Model → Mode cascade: group the flat presets by model (UI-only;
	// the leaf is still a plain configId).
	const groups = buildPickerGroups(selectedAgent, unavailableModels);
	// Group labels the account cannot use, with why, so the Model row can disable
	// + caption them and the disabled-click handler can explain it.
	const unavailableByLabel = new Map(
		groups.flatMap((g) => {
			const reason = g.unavailable ? unavailableReasonForGroup(g, unavailableModels) : undefined;
			return reason ? [[g.label, reason] as const] : [];
		}),
	);
	// Keyed by group label, which is what the Model field's option values are.
	const providerCaptions = new Map(
		groups
			.map((group) => [group.label, providerCaptionForConfig(group.configs[0], catalog)] as const)
			.filter(([, caption]) => caption !== null),
	);
	// Models dev3 offers but the user has not connected. They are the only reason
	// a first-time user learns this is possible at all — nobody goes looking for a
	// capability they have never heard of.
	const lockedGroups = lockedModelGroups(selectedAgent, catalog);
	const lockedByLabel = new Map(lockedGroups.map((group) => [group.label, group.locked as RecommendedModel]));
	// What a Model row shows beside its name: a price or availability note wins over the provider.
	const modelCaption = (label: string): string | null | undefined => {
		const offered = lockedByLabel.get(label);
		const unavailableReason = unavailableByLabel.get(label);
		if (offered) return lockedCaption(offered, t);
		if (unavailableReason) return unavailableModelCaption(unavailableReason, t);
		return providerCaptions.get(label);
	};
	// The filter matches the provider a row shows, not a price note: "vs Fable 5" on
	// every open-source row would make "fable" list them all.
	const searchableProvider = (label: string): string | undefined =>
		lockedByLabel.has(label) || unavailableByLabel.has(label) ? undefined : providerCaptions.get(label) ?? undefined;
	// Headings only earn their space when there are two kinds of row to tell
	// apart; one heading over an undivided list is decoration.
	const builtinSection = lockedGroups.length > 0 ? t("launch.modelSectionBuiltin") : undefined;
	const openSourceSection = lockedGroups.length > 0 ? t("launch.modelSectionOpenSource") : undefined;
	const currentGroupLabel = groupLabelForConfig(selectedAgent, configId) ?? groups[0]?.label ?? "";
	const currentGroup = groups.find((g) => g.label === currentGroupLabel) ?? groups[0];
	const modeConfigs = currentGroup?.configs ?? [];
	// A preset whose "model" is a set of role bindings is the only one with
	// anything to edit here — everything else pins one model dev3 does not own.
	// The pencil opens THIS record, so it has to be a record: the one selected
	// when that is the role-bound one, else the group's first.
	const roleBound = (config: AgentConfiguration) =>
		!!config.modelRoles && Object.keys(config.modelRoles).length > 0;
	const editablePreset =
		modeConfigs.find((config) => config.id === configId && roleBound(config)) ?? modeConfigs.find(roleBound);
	// dev3's curated set moves with releases. The notice appears only on the
	// preset it would rewrite, and only where that preset is about to be used —
	// a banner on every surface would be an ad for our own opinion.
	const revision = useMemo(() => {
		if (!catalog) return null;
		const next = catalogForCurrentRevision(catalog, randomUUID);
		if (!next) return null;
		const updates = pendingPresetUpdates(agents, next, randomUUID);
		return updates.length > 0 ? { catalog: next, updates } : null;
	}, [agents, catalog]);
	const revisionTouchesSelection = !!(
		editablePreset &&
		!revisionAnswered &&
		revision?.updates.some((update) => update.configId === editablePreset.id)
	);

	function emitSelection(nextAgentId: string | null, nextConfigId: string | null) {
		// An account belongs to one registry, so a Claude account cannot travel to a
		// Codex launch: crossing registries drops back to the new harness's default.
		const nextAgent = agents.find((a) => a.id === nextAgentId);
		const prevKind = accountKindOf(selectedAgent, configId);
		const nextKind = accountKindOf(nextAgent, nextConfigId);
		// Auto is not tied to one registry, so it survives a switch between harnesses it can balance.
		const autoTravels = isAutoAccountId(accountId) && nextKind !== "dev3" && isRoutableAccountKind(nextKind);
		if (onAccountChange && accountId !== undefined && prevKind !== nextKind && !autoTravels) onAccountChange(undefined);
		onChange(applyLaunchRestrictions({ agentId: nextAgentId, configId: nextConfigId }, foreignCode));
	}

	function handleProviderChange(nextAgentId: string | null) {
		cancelFavoriteSwitch();
		// Reset config to the new harness's default (which also picks its default
		// Model group + Mode via decomposition on render).
		const agent = agents.find((a) => a.id === nextAgentId);
		const nextConfigId = agent?.defaultConfigId ?? agent?.configurations[0]?.id ?? null;
		modelPickedByHand.current = false;
		appliedFavorite.current = null;
		emitSelection(nextAgentId, nextConfigId);
	}

	function handleModelChange(groupLabel: string) {
		cancelFavoriteSwitch();
		modelPickedByHand.current = groupLabel !== CONNECT_PROVIDER_VALUE;
		// Not a model: the row that exists so connecting is never more than one
		// click away, whether or not anything is being advertised above it.
		if (groupLabel === CONNECT_PROVIDER_VALUE) {
			// dev3 signs in to its own account here; every other agent connects a provider for its presets.
			if (isDev3) harnessSignIn.open(dev3Account);
			else setConnectOpen(true);
			return;
		}
		// Switching Model keeps the current Mode *kind* when the new group has it
		// (bible §1.0 lazy-human), else falls back to its default.
		const group = buildPickerGroups(selectedAgent).find((g) => g.label === groupLabel);
		if (!group) return;
		appliedFavorite.current = null;
		const prev = (selectedAgent && findAgentConfig(selectedAgent, configId)) ?? null;
		const next = pickConfigForModelChange(group, prev);
		emitSelection(agentId, next?.id ?? group.configs[0]?.id ?? null);
	}

	function handleModeChange(nextConfigId: string) {
		cancelFavoriteSwitch();
		emitSelection(agentId, nextConfigId || null);
	}

	// The list a favorite's live model is checked against; null when not loaded.
	const liveModelsFor = (id: string) => (id === storedAgent?.id ? liveModels : (otherLiveModels.get(id) ?? null));
	// Favorites quick-pick: ordered/resolved chips for the popover list + whether
	// the current selection is itself starred (drives the trigger star fill).
	// The loaded live models name this harness's favorites the way its Model field does.
	const chipAgents = agents.map((a) => {
		const models = liveModelsFor(a.id);
		return models ? withLiveModelConfigs(a, models) : a;
	});
	const favoriteChips = showFavorites ? resolveFavoriteChips(favorites, chipAgents) : [];
	// dev3's effort is part of the combo: the one the launch sends (the Effort row's, or the kept pick while the model
	// list is loading or unknown). Every other agent's favorite carries none.
	const currentEffort: FavoriteEffort = isDev3 ? (effortTarget ?? null) : null;
	// A favorite resolved to the model the account lists (another provider key) still names the current combo.
	const currentChip = favoriteChips.find(
		(chip) => chip.agentId === agentId && chip.configId === configId && (chip.harnessThinkingLevel ?? null) === currentEffort,
	);
	const currentIsFavorite = !!currentChip || !!(agentId && configId && isFavorite(favorites, agentId, configId, currentEffort));

	// Puts back what a favorite replaced when the list turns out not to have its model; with nothing recorded, the
	// fallback selection and account.
	function restoreReplaced(replaced: AppliedFavorite["replaced"], selection: AgentConfigSelection, fallbackAccountId: string | null | undefined) {
		modelPickedByHand.current = true;
		appliedFavorite.current = replaced?.favorite ?? null;
		const back = replaced ?? { selection, accountId: fallbackAccountId, bedrockProfile, thinkingLevel };
		onChange(back.selection);
		if (accountId !== back.accountId) onAccountChange?.(back.accountId);
		if (bedrockProfile !== back.bedrockProfile) onBedrockProfileChange?.(back.bedrockProfile);
		if (thinkingLevel !== back.thinkingLevel) onThinkingLevelChange?.(back.thinkingLevel);
	}

	// Another dev3 account signed in to the model's provider (harnessAccountForProvider; exact provider id, so Bedrock
	// never stands in for anthropic). Reads that account's list on the side and returns at once: false when no account serves it.
	function switchAccountFor(fav: SwitchingFavorite): boolean {
		const provider = liveSelectorRef(fav.selector)?.provider;
		if (fav.agentId !== DEV3_AGENT_ID || !onAccountChange || !provider) return false;
		const targetIn = (state: typeof harnessAccounts) =>
			harnessAccountForProvider(state, provider, dev3LaunchAccount(state, isDev3 ? catalogAccountId : undefined)?.id);
		const known = targetIn(harnessAccounts);
		if (harnessAccounts && !known) return false;
		const ticket = ++switchingFavorite.current;
		const stale = () => ticket !== switchingFavorite.current;
		const resolveSwitch = async () => {
			// Accounts still loading, or their read failed: that is not "no account serves it", so ask again.
			const target = known ?? targetIn(await api.request.listHarnessAccounts({}));
			if (!target || stale()) return null;
			const result = await api.request.getAgentLiveModels({ agentId: DEV3_AGENT_ID, accountId: target.id });
			// Only the provider the account was chosen for: another one may bill and limit differently.
			const wanted = liveSelectorRef(fav.selector);
			const listed = result?.status === "resolved" ? result.models.find((m) => m.provider === provider && m.id === wanted?.id) : undefined;
			return listed ? { target, listed } : null;
		};
		resolveSwitch()
			.catch((err: unknown) => {
				console.warn("[AgentConfigPicker] switching dev3 account for a favorite failed:", err);
				return null;
			})
			.then((found) => {
				const settle = () => {
					if (stale()) return;
					if (found) applySwitched.current(fav, found.target, found.listed);
					else toast.info(t("launch.favoriteModelUnavailable", { model: selectorModelName(fav.selector) }));
				};
				if (stale()) return;
				// A launch being sent has the old selection: the answer waits, and counts only if that launch fails.
				if (launchingNow.current) answerAfterLaunch.current = settle;
				else settle();
			});
		return true;
	}

	// The other account lists the model: account, model and effort change together, so no render pairs them wrongly.
	// A ref, so the answer acts on the props of the render it arrives in.
	const applySwitched = useRef<(fav: SwitchingFavorite, target: { id: string; label: string }, listed: { selector: string; name?: string }) => void>(() => {});
	applySwitched.current = (fav, target, listed) => {
		// The account can be removed or signed out while its list was loading.
		const provider = liveSelectorRef(fav.selector)?.provider;
		if (harnessAccounts && !harnessAccounts.accounts.some((a) => a.id === target.id && a.signIns.some((s) => s.provider === provider))) {
			toast.info(t("launch.favoriteModelUnavailable", { model: selectorModelName(fav.selector) }));
			return;
		}
		modelPickedByHand.current = true;
		appliedFavorite.current = { agentId: fav.agentId, selector: listed.selector, replaced: null };
		emitSelection(fav.agentId, liveModelConfigId(fav.presetId, listed.selector));
		onAccountChange?.(target.id);
		onThinkingLevelChange?.(fav.effort);
		toast.info(t("launch.favoriteSwitchedAccount", { account: target.label, model: listed.name || selectorModelName(listed.selector) }), { privateText: target.label });
	};

	// Labels stay in the DOM even when the parent renders them once above a list
	// of pickers: they are the controls' accessible names (Select renders a
	// <button>, which `htmlFor` labels), and they become visible again where the
	// fields stack and no header is shown.
	const labelClass = showLabels
		? "text-xs text-fg-3 block mb-1"
		: "text-xs text-fg-3 block mb-1 [@container_(min-width:34rem)]:sr-only";

	return (
		<div className={`[container-type:inline-size] ${className}`}>
			<div className={pickerFieldsGridClass(showFavorites, showHarness)}>
				{/* Favorites — a compact leading column (peer to Provider/Model/Mode).
				    The narrow star trigger opens the FavoritesMenu popover; the star
				    fills when the current combo is saved. Always present (even with 0
				    favorites) so "Save this combo" stays reachable. Per-picker, so the
				    global list is never duplicated across variant rows (decision 125). */}
				{showFavorites && (
					<div className="min-w-0">
						<label htmlFor={`${idPrefix}-favorites`} className={labelClass}>
							{t("launch.favorites")}
						</label>
						{/* w-fit: the cell is full width while the fields stack, the
						    trigger must not stretch into a giant empty box. */}
						<button
							id={`${idPrefix}-favorites`}
							ref={favCaretRef}
							type="button"
							aria-haspopup="menu"
							aria-expanded={favMenuOpen}
							title={t("launch.favorites")}
							onClick={() => setFavMenuOpen((o) => !o)}
							className={`h-[34px] w-fit px-3 flex items-center justify-center gap-2 bg-elevated rounded-lg border transition-colors outline-none ${
								favMenuOpen ? "border-accent" : "border-edge hover:border-edge-active"
							}`}
						>
							<StarGlyph
								filled={currentIsFavorite}
								className={`text-base ${currentIsFavorite ? "text-favorite" : "text-fg-3"}`}
							/>
							<svg
								className={`w-3 h-3 text-fg-3 flex-shrink-0 transition-transform duration-150 ${favMenuOpen ? "rotate-180" : ""}`}
								viewBox="0 0 12 12"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.8"
								strokeLinecap="round"
								strokeLinejoin="round"
							>
								<polyline points="2,4 6,8 10,4" />
							</svg>
						</button>
					</div>
				)}

				{/* Provider */}
				{showHarness && (
					<div className="min-w-0">
						<label htmlFor={`${idPrefix}-harness`} className={labelClass}>
							{t("launch.harness")}
						</label>
						<Select
							id={`${idPrefix}-harness`}
							value={agentId ?? ""}
							options={installedAgentsFirst(agents, agentAvailability).map((a) => ({ value: a.id, label: a.name }))}
							onChange={(val) => handleProviderChange(val || null)}
							renderOption={renderAgentOption}
						/>
					</div>
				)}

				{/* Model */}
				<div className="min-w-0">
					<label htmlFor={`${idPrefix}-model`} className={labelClass}>
						{t("launch.model")}
					</label>
					{/* The pencil sits beside the field, not inside the list: it edits the
					    preset that is currently selected, and a row in the list is not
					    selected until it is clicked. Only for a preset whose "model" is a
					    set of role bindings — there is nothing else to change. */}
					<div className="flex items-center gap-1.5 min-w-0">
					<Select
						id={`${idPrefix}-model`}
						value={currentGroupLabel}
						options={[
							...groups.map((g) => ({
								value: g.label,
								label: mustPickModel && g.label === currentGroupLabel ? t("harness.modelChoose") : g.label,
								disabled: (groupRequiresPxpipeProxy(g) && !pxpipeProxyEnabled) || !!g.unavailable,
								section: builtinSection,
								searchText: searchableProvider(g.label),
							})),
							...lockedGroups.map((g) => ({
								value: g.label,
								label: g.label,
								disabled: true,
								section: openSourceSection,
							})),
							// `custom` so it renders as its own plain row: it is an action,
							// and captioning it with a provider or a price would be a lie.
							// `alwaysShow`: a model the filter cannot find is what it connects.
							{ value: CONNECT_PROVIDER_VALUE, label: t("launch.connectProvider"), custom: true, alwaysShow: true, section: openSourceSection },
						]}
						onChange={handleModelChange}
						onOptionDisabledClick={handleGatedConfigClick}
						growList
						searchable
						matchOn="label"
						searchPlaceholder={t("launch.searchModels")}
						emptyLabel={t("launch.modelNoMatch")}
						renderOption={(option) => {
							const caption = modelCaption(option.value);
							return (
								<span className="flex items-baseline gap-1.5 min-w-0">
									<span className="truncate">{option.label}</span>
									{caption ? <span className="text-fg-3 text-micro shrink-0">{caption}</span> : null}
								</span>
							);
						}}
					/>
					{editablePreset && selectedAgent && (
						<button
							type="button"
							data-testid={`${idPrefix}-edit-models`}
							title={t("launch.editModels")}
							aria-label={t("launch.editModels")}
							onClick={() =>
								// `section` is a CATEGORY, not the `agents-editor` entry id: the
								// event resolves anything else to the first category, silently,
								// so a wrong value here lands the user on Appearance. `preset`
								// is what turns "the Agents page" into "this preset, selected".
								window.dispatchEvent(
									new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, {
										detail: {
											section: "agents",
											preset: { agentId: selectedAgent.id, configId: editablePreset.id },
										},
									}),
								)
							}
							className="h-[34px] w-[34px] flex items-center justify-center shrink-0 bg-elevated rounded-lg border border-edge text-fg-3 hover:text-fg hover:border-edge-active transition-colors outline-none"
						>
							<svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
								<path d="M12 20h9" />
								<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
							</svg>
						</button>
					)}
					</div>
				</div>

				{/* Mode */}
				<div className="min-w-0">
					<label htmlFor={`${idPrefix}-mode`} className={labelClass}>
						{t("launch.mode")}
					</label>
					<Select
						id={`${idPrefix}-mode`}
						value={configId ?? ""}
						options={modeConfigs.map((c) => {
							const mode = isDev3 ? parseDev3ConfigId(c.id)?.mode : null;
							return {
								value: c.id,
								label: mode === DEV3_MODE_NEVER_ASK ? t("harness.permissionsBypass")
									: mode === DEV3_MODE_ASK_CHANGES ? t("harness.permissionsAsk") : getModeLeafLabel(c),
								disabled: foreignCode && mode === DEV3_MODE_NEVER_ASK,
							};
						})}
						triggerClassName={isDev3 ? "!gap-1 !px-1.5 !text-xs min-h-[34px] [&_.dev3-overflow-scroll-track]:!w-auto [&_.dev3-overflow-scroll-track]:whitespace-normal" : undefined}
						onOptionDisabledClick={isDev3 && foreignCode ? () => toast.info(t("harness.permissionsLocked")) : undefined}
						onChange={handleModeChange}
						// A custom modeLabel ("Auto Code Mode · X-High") outgrows the narrowest
						// column; clipped, sibling presets become indistinguishable (#2396).
						growList
					/>
				</div>

				{wantsEffort && (
					<div className="col-span-full min-w-0 flex items-center gap-2">
						<label htmlFor={`${idPrefix}-effort`} className="text-xs text-fg-3 shrink-0">
							{t("harness.effort")}
						</label>
						<div className="min-w-0 flex-1">
							<Select
								id={`${idPrefix}-effort`}
								value={thinkingLevel && effortLevels.includes(thinkingLevel) ? thinkingLevel : DEFAULT_EFFORT}
								options={[null, ...effortLevels].map((level) => ({ value: level ?? DEFAULT_EFFORT, label: t(effortLabelKey(level)) }))}
								onChange={(val) => {
									cancelFavoriteSwitch();
									onThinkingLevelChange?.(isHarnessThinkingLevel(val) ? val : null);
								}}
							/>
						</div>
					</div>
				)}

				{wantsAwsPick && (
					<div className="col-span-full min-w-0 flex items-center gap-2">
						<label htmlFor={`${idPrefix}-aws-profile`} className="text-xs text-fg-3 shrink-0">
							{t("launch.awsProfile")}
						</label>
						<div className="min-w-0 flex-1">
							<Select
								id={`${idPrefix}-aws-profile`}
								value={bedrockProfile === undefined && inheritAws ? INHERIT_AWS_PROFILE : bedrockProfile ?? NO_AWS_PROFILE}
								options={[
									...(inheritAws ? [{ value: INHERIT_AWS_PROFILE, label: bedrockProfileInheritLabel }] : []),
									{ value: NO_AWS_PROFILE, label: t("launch.awsProfileNone") },
									...awsProfiles.map((p) => ({
										value: p.name,
										label: [p.name, p.awsProfile, p.region].filter(Boolean).join(" · "),
									})),
								]}
								onChange={(val) => {
									cancelFavoriteSwitch();
									onBedrockProfileChange?.(val === INHERIT_AWS_PROFILE ? undefined : val === NO_AWS_PROFILE ? null : val);
								}}
							/>
						</div>
					</div>
				)}

				{mustPickModel && (
					<p className="col-span-full min-w-0 text-xs text-warning-strong text-pretty" data-testid={`${idPrefix}-pick-model`}>
						{t("harness.modelMustPick")}
					</p>
				)}

				{/* The account belongs to the whole selection, not to Provider: its own
				    full-width line keeps the field columns the same height. The indicator
				    renders for every claude/codex harness (its usage limits are how the
				    user picks one) and nothing at all for a harness with no account
				    registry — `empty:hidden` then drops this line entirely. */}
				<div className="col-span-full min-w-0 empty:hidden">
					<AgentAccountIndicator
						agent={selectedAgent}
						configId={configId}
						value={accountId}
						onSelect={onAccountChange && ((next) => {
							// The user's own account pick is never undone by a favorite that does not fit it, nor overtaken by one still loading.
							cancelFavoriteSwitch();
							if (appliedFavorite.current) appliedFavorite.current.replaced = null;
							onAccountChange(next);
						})}
						onAddAccount={onAddAccount}
						projectId={projectId}
						model={selectedAgent && configId ? findAgentConfig(selectedAgent, configId)?.model : undefined}
					/>
				</div>

				{/* Its own full-width line under the fields: it is about the selection as
				    a whole, and it must not squeeze the Model field it sits below. */}
				{revisionTouchesSelection && (
					<button
						type="button"
						data-testid={`${idPrefix}-recommended-update`}
						onClick={() => setUpdateOpen(true)}
						className="col-span-full min-w-0 flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-warning/5 border border-warning/20 text-left hover:border-warning/40 transition-colors"
					>
						<span className="text-warning-strong text-xs shrink-0">&#9888;</span>
						<span className="text-fg-2 text-xs truncate">{t("recommendedUpdate.notice")}</span>
						<span className="text-accent text-xs font-medium shrink-0 ml-auto">
							{t("recommendedUpdate.review")}
						</span>
					</button>
				)}
			</div>

			{showFavorites && favMenuOpen && favCaretRef.current && (
				<FavoritesMenu
					chips={favoriteChips}
					activeAgentId={agentId}
					activeConfigId={configId}
					activeEffort={currentEffort ?? null}
					currentIsFavorite={currentIsFavorite}
					canSaveCurrent={!!(agentId && configId)}
					onToggleCurrent={() => {
						if (agentId && configId) onToggleFavorite?.(agentId, currentChip?.storedConfigId ?? configId, currentEffort);
					}}
					anchorEl={favCaretRef.current}
					triggerRef={favCaretRef}
					onApply={(chip) => {
						// Never another model in its place: an account that does not list it moves to one that serves its provider
						// (switchAccountFor), else keeps the selection and says so.
						const pick = parseLiveModelConfigId(chip.configId);
						const listed = liveModelsFor(chip.agentId);
						setFavMenuOpen(false);
						cancelFavoriteSwitch();
						// Re-applying the current pick replaces nothing, so there is nothing to go back to.
						const same = chip.agentId === agentId && chip.configId === configId;
						const replaced: AppliedFavorite["replaced"] = same
							? (pickedFavorite?.replaced ?? null)
							: { selection: { agentId, configId }, accountId, bedrockProfile, thinkingLevel, favorite: pickedFavorite };
						if (pick && listed && !listed.some((model) => model.selector === pick.selector)) {
							if (!switchAccountFor({ agentId: chip.agentId, presetId: pick.presetId, selector: pick.selector, effort: chip.harnessThinkingLevel ?? null })) {
								toast.info(t("launch.favoriteModelUnavailable", { model: selectorModelName(pick.selector) }));
							}
							return;
						}
						modelPickedByHand.current = true;
						appliedFavorite.current = pick && { agentId: chip.agentId, selector: pick.selector, replaced };
						emitSelection(chip.agentId, chip.configId);
						if (chip.agentId === DEV3_AGENT_ID) onThinkingLevelChange?.(chip.harnessThinkingLevel ?? null);
					}}
					onRemove={(chip) => onToggleFavorite?.(chip.agentId, chip.storedConfigId, chip.harnessThinkingLevel)}
					onClose={() => setFavMenuOpen(false)}
				/>
			)}

			{/* Connecting seeds the catalog and the presets. The presets arrive on the
			    `agentsUpdated` push, which every owner of the `agents` prop must
			    follow (`useAgents`); the catalog has no push, so re-read it here. */}
			{connectOpen && (
				<ConnectProviderModal
					onClose={() => setConnectOpen(false)}
					onConnected={() => setCatalogVersion((v) => v + 1)}
				/>
			)}

			{harnessSignIn.modal}

			{updateOpen && revision && (
				<RecommendedUpdateModal
					updates={revision.updates}
					agentCommands={Object.fromEntries(agents.map((agent) => [agent.id, agent.baseCommand]))}
					onClose={() => setUpdateOpen(false)}
					onApplied={() => {
						setRevisionAnswered(true);
						setCatalogVersion((v) => v + 1);
					}}
				/>
			)}
		</div>
	);
}

export default AgentConfigPicker;
