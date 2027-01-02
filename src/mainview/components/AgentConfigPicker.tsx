import { AUTO_ACCOUNT_ID, isAutoAccountId, isRoutableAccountKind, UNPICKED_ACCOUNT_ID, type AgentAccountKind } from "../../shared/agent-accounts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AgentCheckResult, type AgentConfiguration, type BedrockGeo, type BedrockProfile, type CodingAgent, type FavoriteAgentConfig, remapRetiredConfigId } from "../../shared/types";
import { isFavorite, NO_AWS_PROFILE_ACCOUNT, type FavoriteAccount, type FavoriteEffort } from "../../shared/favorites";
import { useT } from "../i18n";
import AwsProfileField, { useAwsProfiles } from "./AwsProfileField";
import BedrockGeoField from "./BedrockGeoField";
import { bedrockGeoLabel } from "../utils/bedrock-geo";
import { OPEN_SETTINGS_SECTION_EVENT } from "../state";
import { toast } from "../toast";
import { harnessAccountText } from "../harness/HarnessAccountName";
import { useHarnessAccounts } from "../harness/use-harness-accounts";
import { useHarnessSignIn } from "../harness/use-harness-sign-in";
import AgentAccountIndicator, { agentAccountKindFor } from "./AgentAccountIndicator";
import Dev3AccountField from "./Dev3AccountField";
import { DEV3_AGENT_ID, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK, type Dev3Start, onDefaultDev3Account, parseDev3ConfigId } from "../../shared/dev3-agent";
import { clampEffort, type HarnessModelRef, isHarnessThinkingLevel, sameModelOn, type HarnessThinkingLevel } from "../../shared/harness-conversation";
import { useAutoPreviews } from "../harness/auto-previews";
import { EffortSelect } from "../harness/EffortSelect";
import { autoModel, launchPick, listsKnown, subscriptionRoutes, subscriptionUnread } from "../harness/launch-routes";
import { modelKey, type ModelEntry, type ModelRoute, type ModelScope, modelUnder, onlyOnApiKey, regionEntries, rowAcrossRegions, sameScope, usableRoutes } from "../harness/model-routes";
import { isSubscriptionSignIn } from "../../shared/harness-accounts";
import { launchModelOf, useDev3Launch } from "../harness/use-dev3-launch";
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
	type FavoriteChip,
	type PickerGroup,
} from "../utils/agentPicker";
import { useModelCatalog } from "../hooks/useModelCatalog";
import { useLiveModels, useLiveModelsByAgent } from "../hooks/useLiveModels";
import { findAgentConfig, geoConfigId, liveModelConfigId, liveSelectorRef, parseGeoConfigId, parseLiveModelConfigId, withLiveModelConfigs, withSelectedLiveConfig, sameBedrockModel } from "../../shared/agent-live-models";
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
import { agentAwsProvider, agentBedrockProfiles, awsRegionFitsGeo, BEDROCK_GEOS, bedrockModelServedInGeo, normalizeBedrockGeo, preselectBedrockProfile } from "../../shared/llm-provider";

import ConnectProviderModal from "./ConnectProviderModal";
import RecommendedUpdateModal from "./RecommendedUpdateModal";

/** Who a saved dev3 account pays with. */
type Payer = { provider: string; key: boolean };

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

// A dev3 launch: Account ends the first row, Model leads the second with Mode at its end.
const ACCOUNT_CELL = "min-w-0 [@container_(min-width:34rem)]:col-span-2";
const MODEL_CELL_WITH_FAVORITES = "min-w-0 [@container_(min-width:34rem)]:col-span-3";
const MODEL_CELL = "min-w-0 [@container_(min-width:34rem)]:col-span-2";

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
	agents: CodingAgent[];
	agentId: string | null;
	configId: string | null;
	/** What a switch to dev3 Agent starts on, instead of its built-in default: a review keeps an Ask saved in Settings, and Auto saved there is picked. */
	dev3Start?: Dev3Start;
	/** Fires with the full (agentId, configId) pair on any of the three fields
	 *  changing — the parent always gets a consistent selection to persist. */
	onChange: (next: AgentConfigSelection) => void;
	/** Availability results so the Provider dropdown can flag uninstalled agents. */
	agentAvailability?: AgentCheckResult[];
	/** Unique prefix for the three control ids (label htmlFor targets):
	 *  `${idPrefix}-harness` / `-model` / `-mode`. */
	idPrefix: string;
	/** The surface is sending its launch: a dev3 model still waiting for its accounts' lists must not change it. */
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
	onToggleFavorite?: (agentId: string, configId: string, effort?: FavoriteEffort, account?: FavoriteAccount) => void;
	/** Per-launch managed account selection for the account pill under Provider:
	 *  `undefined` → the registry default; `null` → system login; string → account.
	 *  Only meaningful together with `onAccountChange` (spawn surfaces). */
	accountId?: string | null;
	/** When provided, the account pill becomes a LOCAL per-launch selector writing
	 *  here (spawn dialogs). When omitted the pill stays the global default
	 *  switcher (Settings surfaces). */
	onAccountChange?: (accountId: string | null | undefined) => void;
	/** Settings surfaces: a pick is saved, for the provider `pays` names. A model picked under All accounts saves the account that runs it. */
	onDefaultAccountChange?: (accountId: string, pays: Payer | null) => void;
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
	/** Settings only: takes a profile picked from the AWS files, which it saves with its own agent list. */
	onFoundAwsProfile?: (profile: BedrockProfile) => void;
	/** Settings only: the model region is the agent's own there. A launch keeps its pick in `configId` instead. */
	onBedrockGeoChange?: (geo: BedrockGeo) => void;
	/** dev3's own harness: the effort the task starts on (see LaunchVariant). The row appears only with
	 *  `onThinkingLevelChange` and a picked model that offers a choice of levels. */
	thinkingLevel?: HarnessThinkingLevel | null;
	onThinkingLevelChange?: (level: HarnessThinkingLevel | null | undefined) => void;
	/** The task's own level: what the row starts on when the pick is undefined ("keep the task's"); else Default. */
	taskThinkingLevel?: HarnessThinkingLevel | null;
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
	agents,
	agentId,
	configId: storedConfigId,
	dev3Start,
	onChange: onPick,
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
	onDefaultAccountChange,
	onAddAccount,
	projectId,
	bedrockProfile,
	onBedrockProfileChange,
	bedrockProfileInheritLabel,
	onFoundAwsProfile,
	onBedrockGeoChange,
	thinkingLevel,
	onThinkingLevelChange,
	taskThinkingLevel,
	launching = false,
}: AgentConfigPickerProps) {
	const t = useT();
	// Everything below works on the preset; the model region a launch picked travels beside it in the stored id.
	const { baseId, geo: pickedGeo } = parseGeoConfigId(storedConfigId ?? "");
	const configId = storedConfigId && baseId;
	const onChange = (next: AgentConfigSelection) => {
		const keepsGeo = pickedGeo && next.configId && next.agentId === agentId && !mappedByHand(storedAgent && findAgentConfig(storedAgent, next.configId)?.model);
		onPick(keepsGeo && next.configId ? { ...next, configId: geoConfigId(next.configId, pickedGeo) } : next);
	};
	const renderAgentOption = useAgentRenderOption(agentAvailability, t("settings.agentNotInstalled"), t("launch.ownAgentLine"));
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
	// A dev3 favorite applied from another harness is matched against every dev3 account, so the menu reads them too.
	const favMenuOpened = useRef(false);
	if (favMenuOpen) favMenuOpened.current = true;
	const dev3FavoriteInMenu = showFavorites && favMenuOpened.current && favorites.some((f) => f.agentId === DEV3_AGENT_ID);
	const launch = useDev3Launch(
		isDev3 || dev3FavoriteInMenu,
		isDev3 ? { accountId, configId } : { configId: null },
	);
	const picksAccount = isDev3 && !!(onAccountChange ?? onDefaultAccountChange);
	const [autoPreview] = useAutoPreviews([picksAccount && launch.model ? { model: launch.model, thinkingLevel, projectId } : null]);
	// Whether the launch's own account answered yet: until then nothing is decided about its models.
	const ownList = launch.lists.find((list) => list.account.id === launch.current.account?.id);
	const ownRead = ownList?.account.signedIn ? ownList.status !== "loading" : launch.settled;
	const harnessSignIn = useHarnessSignIn();
	/** The Model field lists every account's models, from "All accounts" until it closes. */
	const [browsingAll, setBrowsingAll] = useState(false);
	const [modelListOpens, setModelListOpens] = useState(0);
	const closeAsk = useCallback(() => setAsking(null), []);
	/** Picked there, and more than one account can run it. */
	const [asking, setAsking] = useState<{ entry: ModelEntry; presetId: string } | null>(null);
	/** As the accounts stand now: one that answers late joins the question, one that is gone leaves it. */
	const askedEntry = useMemo((): ModelEntry | null => {
		if (!asking) return null;
		// With nobody left, or all being read again, it stays the same question without an answer.
		return rowAcrossRegions(launch.entries, asking.entry) ?? { ...asking.entry, routes: [] };
	}, [asking, launch.entries]);
	const modelRegions = isDev3 ? regionEntries(picksAccount ? launch.ownEntries : launch.entries, launch.entry) : [];
	// dev3 favorites are listed under any agent, and name an account by its id.
	const favoriteAccounts = useHarnessAccounts(favMenuOpen && favorites.some((favorite) => favorite.agentId === DEV3_AGENT_ID && !!favorite.account));
	// Same guard as the launcher: a preset's baseCommandOverride decides the CLI.
	const awsProvider = agentAwsProvider(storedAgent, storedAgent && configId ? findAgentConfig(storedAgent, configId)?.baseCommandOverride : undefined);
	const onAws = !!awsProvider;
	const awsSettings = awsProvider ? storedAgent?.providerConfig?.[awsProvider] : undefined;
	const agentGeo = normalizeBedrockGeo(awsSettings?.geo);
	const geo = pickedGeo ?? agentGeo;
	// A model mapped by hand runs under its own id, whatever the region says.
	const mappedByHand = (model: string | undefined) => !!model && !!awsSettings?.modelOverrides?.[model]?.trim();
	const servedIn = (model: string | undefined, where: BedrockGeo) =>
		!awsProvider || !model || mappedByHand(model) || bedrockModelServedInGeo(awsProvider, model, where);
	const aws = useAwsProfiles(onAws && onBedrockProfileChange ? storedAgent : undefined);
	const awsProfiles = aws.saved;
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
	// Settings shows a stored default and changes it only on a click: seeding it here would save the agents on open.
	// Until the agents load, nothing is known about the pick: clearing it would save the loss.
	const awsPickTarget = !onBedrockProfileChange || onFoundAwsProfile || !storedAgent
		? undefined
		: !wantsAwsPick
			// Beside "Same as the task" a None is the user's own pick, so it stays. Elsewhere it is only what an agent without profiles shows, and must not follow to the next agent.
			? (bedrockProfile === undefined || (bedrockProfile === null && onAws && inheritAws) ? undefined : "clear")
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
	// Models the CLI reports for this account (omp, pi), or every dev3 account's together, offered as Model groups over
	// its model-free presets; a pick is a plain configId (see agent-live-models).
	const cliModels = useLiveModels(isDev3 ? null : storedAgent, catalogAccountId);
	const liveModels = isDev3 ? (picksAccount && !browsingAll ? launch.ownModels : launch.models) : cliModels;
	// A dev3 model picked before its accounts were read keeps its account until they are; the user's next pick ends the wait.
	const [pendingModel, setPendingModel] = useState<HarnessModelRef | null>(null);
	// Favorites on other harnesses' live models need those harnesses' lists too: for their names, and to check on apply.
	const otherLiveModels = useLiveModelsByAgent(
		showFavorites && favMenuOpen
			? agents.filter((a) => a !== storedAgent && a.id !== DEV3_AGENT_ID && favorites.some((f) => f.agentId === a.id && parseLiveModelConfigId(f.configId))).map((a) => a.id)
			: [],
	);
	const selectedAgent = storedAgent
		? withSelectedLiveConfig(liveModels ? withLiveModelConfigs(storedAgent, liveModels) : storedAgent, configId)
		: undefined;
	// A model the newly selected account does not serve falls back to the same
	// mode without a model. Only on a known list: loading/unknown keeps the pick.
	const livePick = configId ? parseLiveModelConfigId(configId) : null;
	// A dev3 launch keeps it: its Account field says who serves the model instead.
	const livePickGone = !picksAccount && !!livePick && !!liveModels && !liveModels.some((m) => m.selector === livePick.selector);
	const modelPickedByHand = useRef(false);
	const appliedFavorite = useRef<AppliedFavorite | null>(null);
	const pickedFavorite =
		livePick && appliedFavorite.current?.agentId === agentId && appliedFavorite.current?.selector === livePick.selector
			? appliedFavorite.current
			: null;
	// dev3's Effort row: the levels of the picked model, as its account's worker lists them.
	const effortLevels = isDev3 && onThinkingLevelChange && livePick
		? (launch.models?.find((m) => m.selector === livePick.selector)?.thinkingLevels ?? []).filter(isHarnessThinkingLevel)
		: [];
	const wantsEffort = effortLevels.length > 1;
	const effortRoutes = launch.route ? [launch.route]
		: isAutoAccountId(accountId) && launch.entry && listsKnown(launch.lists)
			? subscriptionRoutes(launch.entry).filter(({ option }) => option.provider === launch.model?.provider)
			: [];
	// What the row shows is what the launch sends (review 2680 S1). A shown row stores its value: a level the model
	// lacks becomes the one pi would run, and "keep the task's" becomes the task's level, clamped the same way.
	// A pick for another agent or a listed model without levels is dropped, so the launch keeps the task's own.
	// No model picked yet (the account's default, or auto-pick still to come) says nothing about levels.
	const effortTarget = ((): HarnessThinkingLevel | null | undefined => {
		if (!onThinkingLevelChange) return thinkingLevel;
		if (!isDev3) return undefined;
		if (!livePick || liveModels === null || launch.models === null) return thinkingLevel;
		// Another account's levels say nothing certain about the one this launch ends up on.
		if (picksAccount && (!launch.entry || (!launch.route && !launch.settled))) return thinkingLevel;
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
		const listed = wanted ? (isDev3 ? liveModels.find((model) => modelKey(model) === modelKey(wanted)) : sameModelOn(liveModels, wanted)) : undefined;
		if (listed) {
			appliedFavorite.current = { agentId: pickedFavorite.agentId, selector: listed.selector, replaced: null };
			onChange({ agentId, configId: liveModelConfigId(livePick.presetId, listed.selector) });
			return;
		}
		const { replaced } = pickedFavorite;
		toast.info(t("launch.favoriteModelUnavailable", { model: selectorModelName(livePick.selector) }));
		restoreReplaced(replaced, { agentId, configId: livePick.presetId }, accountId);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- fire once per list and pick, not per render
	}, [liveModels, agentId, configId]);
	// dev3 marks its account's default; without one the user must pick, so nothing is picked for them.
	const leadingModel = isDev3 ? liveModels?.find((m) => m.isDefault) : liveModels?.[0];
	const mustPickModel = picksAccount && !!onAccountChange && ownRead && !!liveModels?.length && !leadingModel && !livePick;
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
	// The account decides the model's provider key: "openai" on an API key, "openai-codex" on ChatGPT.
	const routedModel = launch.route && launch.model && launch.route.option.provider !== launch.model.provider ? launch.route.option : null;
	useEffect(() => {
		if (isDev3 && routedModel && livePick) onChange({ agentId, configId: liveModelConfigId(livePick.presetId, `${routedModel.provider}/${routedModel.id}`) });
		// eslint-disable-next-line react-hooks/exhaustive-deps -- once per account and model
	}, [routedModel, configId]);
	// Auto picked before the lists answered keeps the model as it was stored: once no subscription can have that key, it takes theirs.
	const keptByAuto = useRef<string | null>(null);
	useEffect(() => {
		const { entry, lists, model } = launch;
		if (!isDev3 || launching || !launch.current.auto || !entry || !model || !livePick || keptByAuto.current !== modelKey(model)) return;
		if (subscriptionUnread(lists, model.provider) || subscriptionRoutes(entry).some(({ option }) => option.provider === model.provider)) return;
		const key = autoModel(entry);
		if (key) onChange({ agentId, configId: liveModelConfigId(livePick.presetId, `${key.provider}/${key.id}`) });
		// eslint-disable-next-line react-hooks/exhaustive-deps -- runs as the lists answer
	}, [launch, accountId, launching]);
	// The model the wait was for, once it can be told who serves it. Never while the launch is being sent.
	useEffect(() => {
		if (!pendingModel || launching) return;
		if (!launch.model || modelKey(launch.model) !== modelKey(pendingModel)) {
			setPendingModel(null);
			return;
		}
		if (!launch.route && !launch.settled) return;
		setPendingModel(null);
		if (launch.entry) applyDev3Model(livePick?.presetId ?? "", launch.entry.option, agentId);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- settles when the lists answer
	}, [pendingModel, launch, launching]);
	// Preset models the signed-in account cannot select (Codex/Cursor probe their
	// CLI's catalog; every other agent — and any failed probe — resolves to null,
	// which flags nothing). Passed the picker's account so the probe reads the same
	// account a launch would. See useUnavailableModels.
	const unavailableModels = useUnavailableModels(storedAgent, catalogAccountId);
	// Provider → Model → Mode cascade: group the flat presets by model (UI-only;
	// the leaf is still a plain configId).
	const groups = buildPickerGroups(selectedAgent, unavailableModels, { keepConfigIds: [configId], pxpipeProxyEnabled });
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
	// Across all accounts each row says whose model it is; under one account they would all say the same.
	const dev3Sections = new Map(isDev3 && (!picksAccount || browsingAll || !launch.scope) ? groups.flatMap((group) => {
		const model = launchModelOf(group.configs[0]?.id);
		const entry = model && launch.entries.find((candidate) => candidate.key === modelKey(model));
		return entry ? [[group.label, entry.section] as const] : [];
	}) : []);
	const apiKeyLabels = new Set(isDev3 && (browsingAll || !launch.scope) ? groups.flatMap((group) => {
		const model = launchModelOf(group.configs[0]?.id);
		const entry = model && launch.entries.find((candidate) => candidate.key === modelKey(model));
		return entry && onlyOnApiKey(entry) ? [group.label] : [];
	}) : []);
	// What a Model row shows beside its name: a price or availability note wins over the provider.
	const modelCaption = (label: string): string | null | undefined => {
		const offered = lockedByLabel.get(label);
		const unavailableReason = unavailableByLabel.get(label);
		if (offered) return lockedCaption(offered, t);
		if (isDev3) return dev3Sections.get(label);
		if (unavailableReason) return unavailableModelCaption(unavailableReason, t);
		if (groups.find((group) => group.label === label)?.configs.every((config) => !servedIn(config.model, geo))) return t("launch.modelNotInRegion", { region: bedrockGeoLabel(geo) });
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
	const currentModel = selectedAgent && findAgentConfig(selectedAgent, configId)?.model;
	const awsRegion = awsProfiles.find((profile) => profile.name === bedrockProfile)?.region;
	const regionProblem = !onAws || mappedByHand(currentModel)
		? null
		: !servedIn(currentModel, geo)
			? t("settings.modelRegionLacks", { region: bedrockGeoLabel(geo), models: currentGroupLabel })
			: awsRegion && !awsRegionFitsGeo(awsRegion, geo)
				? t("launch.modelRegionMismatch", { region: bedrockGeoLabel(geo), awsRegion })
				: null;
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

	function emitSelection(nextAgentId: string | null, nextConfigId: string | null, exactly = false) {
		// An account belongs to one registry, so a Claude account cannot travel to a
		// Codex launch: crossing registries drops back to the new harness's default.
		const nextAgent = agents.find((a) => a.id === nextAgentId);
		const prevKind = accountKindOf(selectedAgent, configId);
		const nextKind = accountKindOf(nextAgent, nextConfigId);
		// Auto is not tied to one registry, so it survives a switch between harnesses it can balance; dev3's own default stays with dev3.
		const autoTravels = isAutoAccountId(accountId) && nextKind !== "dev3" && isRoutableAccountKind(nextKind) && !(isDev3 && dev3Start?.accountId === AUTO_ACCOUNT_ID);
		const startsOn = nextKind === "dev3" ? dev3Start?.accountId : undefined;
		// AWS pays from here on and the login field goes away: a login picked for the previous agent would go along unseen.
		const movesToAws = !onAws && !!agentAwsProvider(nextAgent, nextAgent && nextConfigId ? findAgentConfig(nextAgent, nextConfigId)?.baseCommandOverride : undefined);
		if (onAccountChange && accountId !== startsOn && (movesToAws || (prevKind !== nextKind && !autoTravels))) onAccountChange(startsOn);
		(exactly ? onPick : onChange)({ agentId: nextAgentId, configId: nextConfigId });
	}

	/** Puts a dev3 model on the account that will run it: this one, the only other subscription, or none until the user picks. A saved default keeps its account. */
	function applyDev3Model(presetId: string, model: HarnessModelRef, nextAgentId: string | null) {
		const entry = launch.entries.find((candidate) => candidate.key === modelKey(model));
		const startsOn = isDev3 ? undefined : dev3Start?.accountId;
		const current = startsOn ? { stored: startsOn, auto: isAutoAccountId(startsOn), account: launch.accounts?.find((account) => account.id === startsOn) ?? null } : launch.current;
		const pick = entry && launchPick(entry, current, launch.model);
		// Another account takes over only when every one of them has answered.
		const waits = !pick || (pick.accountId !== undefined && !launch.settled);
		const target = waits ? model : pick.model;
		emitSelection(nextAgentId, liveModelConfigId(presetId, `${target.provider}/${target.id}`));
		if (!waits && pick.accountId !== undefined) onAccountChange?.(pick.accountId);
		setPendingModel(waits ? model : null);
	}

	/** Puts the launch on one account and one of its models; without a model, on the account's default. */
	function runOn(accountId: string, presetId: string, model: HarnessModelRef | null, pays: Payer | null) {
		setPendingModel(null);
		appliedFavorite.current = null;
		modelPickedByHand.current = !!model;
		const nextConfigId = model ? liveModelConfigId(presetId, `${model.provider}/${model.id}`) : presetId;
		if (nextConfigId !== configId) emitSelection(agentId, nextConfigId);
		saveAccount(accountId, pays);
	}
	const saveAccount = (accountId: string, pays: Payer | null) => (onAccountChange ? onAccountChange(accountId) : onDefaultAccountChange?.(accountId, pays));
	const dev3Preset = livePick?.presetId ?? configId ?? "";
	const answerWith = ({ account, option, billing }: ModelRoute, presetId = asking?.presetId ?? dev3Preset) => runOn(account.id, presetId, option, { provider: option.provider, key: billing !== "subscription" });
	const openModels = () => setModelListOpens((count) => count + 1);
	/** The account's models open at once, on the one the launch would now run: a changed model is never a surprise. */
	function pickAccount(scope: ModelScope) {
		// A favorite still waiting for the lists must not move the launch off the account picked here.
		setPendingModel(null);
		// Its own account again changes nothing, unless the model does not run there as it stands.
		const stands = sameScope(scope, launch.scope) && (!!launch.route || !launch.ownModels);
		const model = stands ? null : modelUnder(launch.lists, scope, launch.model);
		// Without a model, an account of several sign-ins would start on another of them: the launch stays as it is and says so.
		const several = (launch.accounts?.find(({ id }) => id === scope.accountId)?.signIns?.length ?? 0) > 1;
		const pays = { provider: scope.provider, key: !isSubscriptionSignIn(scope.provider, scope.type) };
		if (!stands && (model || !several)) runOn(scope.accountId, dev3Preset, model, pays);
		// Shown only as the fallback until now: picked, it stays when that changes.
		else if (accountId !== scope.accountId) saveAccount(scope.accountId, pays);
		openModels();
	}
	function pickAuto() {
		const unread = !!launch.model && subscriptionUnread(launch.lists, launch.model.provider);
		const own = unread ? launch.model : launch.entry && autoModel(launch.entry);
		const start = launch.entries.find(autoModel);
		// An account whose list is not known may be the one that runs this model, so nothing replaces it yet.
		const instead = start && (listsKnown(launch.lists) || !launch.model) ? autoModel(start) : launch.model;
		keptByAuto.current = launch.model && modelKey(launch.model);
		const next = own ?? instead;
		runOn(AUTO_ACCOUNT_ID, dev3Preset, next, next && { provider: next.provider, key: false });
		openModels();
	}

	function handleProviderChange(nextAgentId: string | null) {
		setPendingModel(null);
		// Reset config to the new harness's default (which also picks its default
		// Model group + Mode via decomposition on render).
		const agent = agents.find((a) => a.id === nextAgentId);
		const ownStart = nextAgentId === DEV3_AGENT_ID ? dev3Start : undefined;
		const presetId = ownStart?.configId ?? agent?.defaultConfigId ?? agent?.configurations[0]?.id ?? null;
		const nextConfigId = ownStart ? onDefaultDev3Account({ agentId: nextAgentId, configId: presetId }, ownStart).configId : presetId;
		modelPickedByHand.current = false;
		appliedFavorite.current = null;
		emitSelection(nextAgentId, nextConfigId);
	}

	function handleModelChange(groupLabel: string) {
		setPendingModel(null);
		modelPickedByHand.current = groupLabel !== CONNECT_PROVIDER_VALUE;
		// Not a model: the row that exists so connecting is never more than one
		// click away, whether or not anything is being advertised above it.
		if (groupLabel === CONNECT_PROVIDER_VALUE) {
			// dev3 signs in to its own account here; every other agent connects a provider for its presets.
			if (isDev3) harnessSignIn.open(launch.current.account);
			else setConnectOpen(true);
			return;
		}
		// Switching Model keeps the current Mode *kind* when the new group has it
		// (bible §1.0 lazy-human), else falls back to its default.
		const group = groups.find((g) => g.label === groupLabel);
		if (!group) return;
		appliedFavorite.current = null;
		const prev = (selectedAgent && findAgentConfig(selectedAgent, configId)) ?? null;
		const next = pickConfigForModelChange(group, prev);
		const nextId = next?.id ?? group.configs[0]?.id ?? null;
		const model = isDev3 ? launchModelOf(nextId) : null;
		const entry = model && launch.entries.find((candidate) => candidate.key === modelKey(model));
		if (picksAccount && entry && nextId && (browsingAll || (!launch.scope && !launch.current.auto && !launch.current.bySettings))) {
			const presetId = parseLiveModelConfigId(nextId)?.presetId ?? nextId;
			const routes = usableRoutes(rowAcrossRegions(launch.entries, entry) ?? entry);
			// The launch's own account may still run its model when its list could not be read: no other takes over unasked.
			const ownUnread = ownList?.status === "failed" && !!launch.model && (entry.key === modelKey(launch.model) || sameBedrockModel(entry.option, launch.model));
			if (routes.length === 1 && launch.settled && !ownUnread) answerWith(routes[0], presetId);
			else setAsking({ entry, presetId });
		} else if (model && nextId && (!picksAccount || launch.current.bySettings)) applyDev3Model(parseLiveModelConfigId(nextId)?.presetId ?? nextId, model, agentId);
		else emitSelection(agentId, nextId);
	}

	function handleModeChange(nextConfigId: string) {
		emitSelection(agentId, nextConfigId || null);
	}

	// The list a favorite's live model is checked against; null when not loaded.
	// A favorite may name a region that has no row of its own.
	const liveModelsFor = (id: string) => (id === DEV3_AGENT_ID ? launch.everyModel : id === storedAgent?.id ? liveModels : (otherLiveModels.get(id) ?? null));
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
	// Only where the account decides who pays and the row shows it: an AWS profile, or a dev3 account the user picked.
	// An agent without profiles has no pick to hold, and its row shows None all the same.
	const awsNone = !!onBedrockProfileChange && (bedrockProfile === null || (bedrockProfile === undefined && !inheritAws && !wantsAwsPick));
	// With no pick, the row shows the default account and the launch pays with it, so that is the one a favorite names.
	const currentAccount: FavoriteAccount = isDev3 ? (accountId === UNPICKED_ACCOUNT_ID ? null : (accountId ?? (launch.current.auto ? AUTO_ACCOUNT_ID : launch.current.account?.id) ?? null)) : onAws ? (awsNone ? NO_AWS_PROFILE_ACCOUNT : (bedrockProfile ?? null)) : null;
	const accountUnread = isDev3 ? !accountId && !launch.accounts : onAws && !!onBedrockProfileChange && wantsAwsPick && !awsPickValid;
	// A favorite resolved to the model the account lists (another provider key) still names the current combo. One that names
	// no account does not: the same combo can be saved for this account beside it.
	const currentChip = favoriteChips.find(
		(chip) => chip.agentId === agentId && chip.configId === storedConfigId && (chip.harnessThinkingLevel ?? null) === currentEffort && (chip.account ?? null) === currentAccount,
	);
	const currentIsFavorite = !!currentChip || !!(agentId && storedConfigId && isFavorite(favorites, agentId, storedConfigId, currentEffort, currentAccount));
	const favoriteAccountName = (chip: FavoriteChip): string | null => {
		if (chip.account === NO_AWS_PROFILE_ACCOUNT) return t("launch.awsProfileNone");
		if (chip.agentId !== DEV3_AGENT_ID || !chip.account) return chip.account ?? null;
		if (isAutoAccountId(chip.account)) return t("launch.dev3Auto");
		if (!favoriteAccounts) return null;
		const account = favoriteAccounts.accounts.find(({ id }) => id === chip.account);
		return account ? harnessAccountText(t, account) : t("launch.favoriteAccountGone");
	};

	/** False once a read says it is gone; dev3 accounts not read yet count as known, and the launch checks them itself. */
	function favoriteAccountKnown(chip: FavoriteChip): boolean {
		if (chip.agentId === DEV3_AGENT_ID) return isAutoAccountId(chip.account) || !favoriteAccounts || favoriteAccounts.accounts.some(({ id }) => id === chip.account);
		return chip.account === NO_AWS_PROFILE_ACCOUNT || agentBedrockProfiles(agents.find(({ id }) => id === chip.agentId)).some(({ name }) => name === chip.account);
	}

	/** Puts a favorite's own account on the pick. One that is gone leaves the launch's own, and says that somebody else pays. */
	function applyFavoriteAccount(chip: FavoriteChip) {
		if (!chip.account) return;
		if (!favoriteAccountKnown(chip)) return toast.info(t("launch.favoriteAccountUnavailable"));
		if (chip.agentId === DEV3_AGENT_ID) onAccountChange?.(chip.account);
		else onBedrockProfileChange?.(chip.account === NO_AWS_PROFILE_ACCOUNT ? null : chip.account);
	}

	// Puts back what a favorite replaced when the list turns out not to have its model; with nothing recorded, the
	// fallback selection and account.
	function restoreReplaced(replaced: AppliedFavorite["replaced"], selection: AgentConfigSelection, fallbackAccountId: string | null | undefined) {
		modelPickedByHand.current = true;
		appliedFavorite.current = replaced?.favorite ?? null;
		const back = replaced ?? { selection, accountId: fallbackAccountId, bedrockProfile, thinkingLevel };
		onPick(back.selection);
		if (accountId !== back.accountId) onAccountChange?.(back.accountId);
		if (bedrockProfile !== back.bedrockProfile) onBedrockProfileChange?.(back.bedrockProfile);
		if (thinkingLevel !== back.thinkingLevel) onThinkingLevelChange?.(back.thinkingLevel);
	}

	// Labels stay in the DOM even when the parent renders them once above a list
	// of pickers: they are the controls' accessible names (Select renders a
	// <button>, which `htmlFor` labels), and they become visible again where the
	// fields stack and no header is shown.
	const labelClass = showLabels || picksAccount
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
							{t("launch.agent")}
						</label>
						<Select
							id={`${idPrefix}-harness`}
							value={agentId ?? ""}
							options={installedAgentsFirst(agents, agentAvailability).map((a) => ({ value: a.id, label: a.name }))}
							onChange={(val) => handleProviderChange(val || null)}
							growList
							renderOption={renderAgentOption}
						/>
					</div>
				)}

				{/* A dev3 launch picks its account first: the Model field then lists that account's models only. */}
				{picksAccount && (
					<Dev3AccountField
						id={`${idPrefix}-account`}
						className={showHarness ? ACCOUNT_CELL : undefined}
						launch={launch}
						preview={autoPreview}
						forDefault={!onAccountChange}
						labelClass={labelClass}
						onSignIn={harnessSignIn.open}
						onPick={pickAccount}
						onAuto={pickAuto}
						browsingAll={browsingAll}
						onBrowseAll={() => {
							setBrowsingAll(true);
							openModels();
						}}
						asking={askedEntry}
						onAnswer={answerWith}
						onAskClosed={closeAsk}
					/>
				)}

				{/* Model */}
				<div className={picksAccount && showHarness ? (showFavorites ? MODEL_CELL_WITH_FAVORITES : MODEL_CELL) : "min-w-0"}>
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
							// Not under All accounts: it adds to one account.
							...(browsingAll ? [] : [{ value: CONNECT_PROVIDER_VALUE, label: t("launch.connectProvider"), custom: true, alwaysShow: true, section: openSourceSection }]),
						]}
						onChange={handleModelChange}
						openSignal={modelListOpens}
						onClose={() => setBrowsingAll(false)}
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
									{apiKeyLabels.has(option.value) && <span className="text-fg-3 text-micro px-1 py-px bg-raised rounded shrink-0">API</span>}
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
							};
						})}
						triggerClassName={isDev3 ? "!gap-1 !px-1.5 !text-xs min-h-[34px] [&_.dev3-overflow-scroll-track]:!w-auto [&_.dev3-overflow-scroll-track]:whitespace-normal" : undefined}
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
							<EffortSelect
								id={`${idPrefix}-effort`}
								value={thinkingLevel}
								levels={effortLevels}
								routes={effortRoutes}
								onChange={(level) => onThinkingLevelChange?.(level)}
							/>
						</div>
					</div>
				)}

				{modelRegions.length > 0 && (
					<div className="col-span-full min-w-0">
						<BedrockGeoField
							id={`${idPrefix}-model-region`}
							value={modelRegions.find(({ entry }) => entry.key === launch.entry?.key)?.geo ?? null}
							geos={modelRegions.map(({ geo: where }) => where)}
							onChange={(where) => {
								const picked = modelRegions.find((region) => region.geo === where);
								if (picked && livePick) applyDev3Model(livePick.presetId, picked.entry.option, agentId);
							}}
						/>
					</div>
				)}

				{onAws && (
					<div className="col-span-full min-w-0 flex flex-wrap items-center gap-x-4 gap-y-2">
						{onBedrockProfileChange && (
							<AwsProfileField
								key={agentId}
								id={`${idPrefix}-aws-profile`}
								profiles={aws}
								value={bedrockProfile}
								inheritLabel={bedrockProfileInheritLabel}
								onChange={onBedrockProfileChange}
								onPickFound={onFoundAwsProfile}
							/>
						)}
						{!mappedByHand(currentModel) && (
							<BedrockGeoField
								id={`${idPrefix}-model-region`}
								value={geo}
								geos={BEDROCK_GEOS}
								serves={(where) => servedIn(currentModel, where)}
								onChange={(next) => {
									if (onBedrockGeoChange) return onBedrockGeoChange(next);
									if (configId) onPick({ agentId, configId: geoConfigId(configId, next === agentGeo ? null : next) });
								}}
							/>
						)}
						{regionProblem && (
							<p role="status" className="basis-full text-xs text-warning-strong text-pretty">{regionProblem}</p>
						)}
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
					{!picksAccount && !onAws && <AgentAccountIndicator
						agent={selectedAgent}
						configId={configId}
						value={accountId}
						onSelect={onAccountChange && ((next) => {
							// The user's own account pick is never undone by a favorite that does not fit it.
							if (appliedFavorite.current) appliedFavorite.current.replaced = null;
							onAccountChange(next);
						})}
						onAddAccount={onAddAccount}
						projectId={projectId}
						model={selectedAgent && configId ? findAgentConfig(selectedAgent, configId)?.model : undefined}
					/>}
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
					activeConfigId={storedConfigId}
					activeEffort={currentEffort ?? null}
					activeAccount={currentAccount}
					accountName={favoriteAccountName}
					currentIsFavorite={currentIsFavorite}
					canSaveCurrent={!!(agentId && storedConfigId) && (!accountUnread || currentIsFavorite)}
					onToggleCurrent={() => {
						if (agentId && storedConfigId) onToggleFavorite?.(agentId, currentChip?.storedConfigId ?? storedConfigId, currentEffort, currentAccount);
					}}
					anchorEl={favCaretRef.current}
					triggerRef={favCaretRef}
					onApply={(chip) => {
						// Never another model in its place: one that nobody lists keeps the selection and says so.
						const pick = parseLiveModelConfigId(chip.configId);
						const listed = liveModelsFor(chip.agentId);
						const toDev3 = chip.agentId === DEV3_AGENT_ID;
						setFavMenuOpen(false);
						setPendingModel(null);
						// Re-applying the current pick replaces nothing, so there is nothing to go back to.
						const same = chip.agentId === agentId && chip.configId === storedConfigId;
						const replaced: AppliedFavorite["replaced"] = same
							? (pickedFavorite?.replaced ?? null)
							: { selection: { agentId, configId: storedConfigId }, accountId, bedrockProfile, thinkingLevel, favorite: pickedFavorite };
						const wanted = pick && toDev3 ? launchModelOf(chip.configId) : null;
						const served = wanted
							? !launch.settled || launch.entries.some((entry) => entry.key === modelKey(wanted))
							: !pick || !listed || listed.some((model) => model.selector === pick.selector);
						if (!served) {
							toast.info(t("launch.favoriteModelUnavailable", { model: selectorModelName(pick?.selector ?? "") }));
							return;
						}
						if (pick && wanted) {
							modelPickedByHand.current = true;
							appliedFavorite.current = null;
							// Its own account runs it, or the launch says why not: no other account may take over. The chip's id is keyed
							// for the account the dialog is on now, so the saved one says how the favorite's own account pays.
							if (chip.account && favoriteAccountKnown(chip)) emitSelection(chip.agentId, remapRetiredConfigId(chip.storedConfigId) ?? chip.storedConfigId);
							else applyDev3Model(pick.presetId, wanted, chip.agentId);
							onThinkingLevelChange?.(chip.harnessThinkingLevel ?? null);
							applyFavoriteAccount(chip);
							return;
						}
						modelPickedByHand.current = true;
						appliedFavorite.current = pick && { agentId: chip.agentId, selector: pick.selector, replaced };
						emitSelection(chip.agentId, chip.configId, true);
						if (toDev3) onThinkingLevelChange?.(chip.harnessThinkingLevel ?? null);
						applyFavoriteAccount(chip);
					}}
					onRemove={(chip) => onToggleFavorite?.(chip.agentId, chip.storedConfigId, chip.harnessThinkingLevel, chip.account)}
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
