import { modifierLabel } from "../utils/platform";
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useT, type TFunction } from "../i18n";
import { DEV3_AGENT, DEV3_AGENT_ID } from "../../shared/dev3-agent";
import { agentKey } from "../../shared/agent-adapters/families";
import type { CodingAgent } from "../../shared/types";
import { ownHarnessOn } from "../../shared/own-harness";
import { AGENTS_SETTINGS_ROUTE, type NavigateOptions, type Route, type SettingsPresetTarget } from "../state";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { useIsControlHidden } from "../hooks/useIsControlHidden";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";
import {
	CLAUDE_SETTINGS_AGENT_ID,
	filterSettingsEntries,
	groupSettingsEntriesByCategory,
	SETTINGS_CATEGORIES,
	settingsEntryPage,
	settingsEntryShown,
	settingsLocation,
	type SettingsCategoryId,
	type SettingsEntryAnchor,
	type SettingsEntry as SettingsRegistryEntry,
} from "../settings-registry";
import { SettingsControllerContext, type SettingsNavigation as SettingsPageNavigation, useGlobalSettingsController } from "../settings-sections/controller";
import { SettingsCategoryPage, useRegisteredSettingsSections } from "../settings-sections/SettingsCategoryPage";

const ANCHOR_WAIT_MS = 5_000;
const USER_SCROLL_EVENTS = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

/**
 * A section still loading its rows grows after the link lands, and a last section cannot be scrolled to its top
 * until it has: scroll to it again while it grows, until the user scrolls or clicks themselves.
 */
function followGrowingAnchor(element: HTMLElement): () => void {
	if (typeof ResizeObserver === "undefined") return () => {};
	const height = () => element.offsetHeight + (element.parentElement?.offsetHeight ?? 0);
	let landedAt = height();
	const observer = new ResizeObserver(() => {
		if (height() === landedAt) return;
		landedAt = height();
		// At once: rows that arrive while the first scroll is on its way can end it short of the section.
		element.scrollIntoView?.({ behavior: "auto", block: "start" });
	});
	const stop = () => {
		observer.disconnect();
		window.clearTimeout(timer);
		for (const type of USER_SCROLL_EVENTS) window.removeEventListener(type, stop, true);
	};
	observer.observe(element);
	// A row above that settles after its settings load moves this one without resizing it.
	if (element.parentElement) observer.observe(element.parentElement);
	const timer = window.setTimeout(stop, ANCHOR_WAIT_MS);
	for (const type of USER_SCROLL_EVENTS) window.addEventListener(type, stop, { capture: true, passive: true });
	return stop;
}

/** Marks the row a jump lands on: the last ones of a page cannot scroll to the top, so the place alone does not name them. */
function flashLandedEntry(element: HTMLElement): void {
	element.classList.remove("settings-entry-landed");
	void element.offsetWidth;
	element.classList.add("settings-entry-landed");
	element.addEventListener("animationend", (event) => {
		if (event.target === element) element.classList.remove("settings-entry-landed");
	});
}

/** Claude Code's own rows belong to any agent that runs it, and to stock Claude, where their links lead. */
function hasClaudeSettings(agent: CodingAgent): boolean {
	return agent.id === CLAUDE_SETTINGS_AGENT_ID || agentKey(agent.baseCommand, agent.agentFamily) === "claude";
}

/** The inner page a search result is on; null for one on its category's own page. */
function entryPageName(entry: SettingsRegistryEntry): string | null {
	const page = settingsEntryPage(entry);
	return page === "dev3" ? DEV3_AGENT.name : page === "claude" ? "Claude" : null;
}

type SettingsRoute = Extract<Route, { screen: "settings" }>;

/** The route says which page is open, so Back, Forward and links all land where the user has been. */
function GlobalSettings({
	route,
	navigate,
}: {
	route: SettingsRoute;
	navigate: (route: Route, options?: NavigateOptions) => void;
}) {
	const t = useT();
	const narrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	// The "keyboard-shortcut-editor" control (§5.10) hides the Keyboard category
	// — the ⌘/ reference overlay is a different surface and stays reachable.
	const keyboardEditorHidden = useIsControlHidden("keyboard-shortcut-editor");
	const visibleSettingsCategories = keyboardEditorHidden
		? SETTINGS_CATEGORIES.filter((category) => category.id !== "keyboard")
		: SETTINGS_CATEGORIES;
	const location = settingsLocation(route);
	// A hidden category falls back into the visible list, not to a page with no row in the menu.
	const activeCategory: SettingsCategoryId = visibleSettingsCategories.some(({ id }) => id === location.category) ? location.category : visibleSettingsCategories[0].id;
	// Narrow: the list of categories first, one page at a time after it.
	const listOnly = narrow && !route.section && !route.anchor && !location.agentId;
	const [searchQuery, setSearchQuery] = useState("");
	const [pendingAnchor, setPendingAnchor] = useState<string | null>(route.anchor ?? null);
	// A deep-link that names a preset, held until the agents list has loaded and
	// the Agents page has actually pointed at it. One-shot: leaving it set would
	// yank the selection back on every later visit to this screen.
	const [focusPreset, setFocusPreset] = useState<SettingsPresetTarget | null>(route.preset ?? null);
	const clearFocusPreset = useCallback(() => setFocusPreset(null), []);
	const detailHeadingRef = useRef<HTMLHeadingElement>(null);
	const stopFollowingAnchorRef = useRef<() => void>(() => {});
	useEffect(() => () => stopFollowingAnchorRef.current(), []);
	const detailRef = useRef<HTMLElement>(null);
	// An agent's page is a step of its own: Back, Esc and its back button all return to the list.
	const openAgent = useCallback(
		(agentId: string) => {
			navigate(AGENTS_SETTINGS_ROUTE, { replace: true });
			navigate({ ...AGENTS_SETTINGS_ROUTE, agent: agentId });
		},
		[navigate],
	);
	const openAgentList = useCallback(() => navigate(AGENTS_SETTINGS_ROUTE, { replace: true }), [navigate]);
	const openSettings = useCallback<SettingsPageNavigation["openSettings"]>((target) => navigate({ screen: "settings", ...target }), [navigate]);
	const controller = useGlobalSettingsController({ focusPreset, clearFocusPreset, openAgentId: location.agentId, openAgent, openAgentList, openSettings });
	const { agents } = controller;
	const terminalAgent = location.agentId === DEV3_AGENT_ID ? undefined : agents.find(({ id }) => id === location.agentId);
	// An agent that is gone, or dev3 Agent while it is off, has no page: its list shows instead.
	const agentPage = !location.agentId
		? null
		: location.agentId === DEV3_AGENT_ID
			? (ownHarnessOn(controller.globalSettings) ? "dev3" : null)
			: terminalAgent || agents.length === 0 ? "terminal" : null;
	const pageKey = agentPage ? `agents/${location.agentId}` : activeCategory;
	const sections = useRegisteredSettingsSections();
	const registeredEntries = useMemo(() => sections.flatMap((section) => section.def.entries), [sections]);
	const visibleCategoryIds = useMemo(
		() => new Set(visibleSettingsCategories.map((category) => category.id)),
		[visibleSettingsCategories],
	);
	// Search is an entry point like the palette and the native menu (§5.10
	// finding #2): a hidden category's rows must not surface here either, or
	// picking one lands the user on a category the reset effect bounces away
	// from with no explanation.
	const filteredSettingsEntries = useMemo(
		() =>
			filterSettingsEntries(searchQuery, t, registeredEntries).filter(
				(entry) => visibleCategoryIds.has(entry.category) && settingsEntryShown(entry, controller.globalSettings),
			),
		[searchQuery, t, registeredEntries, visibleCategoryIds, controller.globalSettings],
	);
	const groupedSearchResults = useMemo(
		() => groupSettingsEntriesByCategory(filteredSettingsEntries),
		[filteredSettingsEntries],
	);
	useEffect(() => {
		setSearchQuery("");
		setPendingAnchor(route.anchor ?? null);
		setFocusPreset(route.preset ?? null);
		if (route.preset && detailRef.current) detailRef.current.scrollTop = 0;
	}, [route]);

	// A page opens at its top. Coming back from an agent, the list keeps that agent's row focused and in view.
	const shownPageRef = useRef<{ key: string; agentId: string | null }>({ key: pageKey, agentId: agentPage && location.agentId });
	useEffect(() => {
		const from = shownPageRef.current;
		if (from.key === pageKey) return;
		shownPageRef.current = { key: pageKey, agentId: agentPage && location.agentId };
		if (detailRef.current) detailRef.current.scrollTop = 0;
		if (agentPage) detailHeadingRef.current?.focus({ preventScroll: true });
		else if (from.agentId && activeCategory === "agents") {
			const row = detailRef.current?.querySelector<HTMLElement>(`[data-agent-row="${CSS.escape(from.agentId)}"]`);
			// A row of the folded part is hidden again: its toggle stands for it.
			const target = (row?.closest("[hidden]")?.previousElementSibling as HTMLElement | null | undefined) ?? row;
			target?.focus({ preventScroll: true });
			target?.scrollIntoView?.({ block: "nearest" });
		}
	}, [pageKey, agentPage, location.agentId, activeCategory]);

	useEffect(() => {
		if (!pendingAnchor || searchQuery.trim()) return;
		const land = (): boolean => {
			const element = document.querySelector(`[data-settings-entry="${pendingAnchor}"]`) as HTMLElement | null;
			if (!element) return false;
			element.scrollIntoView?.({ behavior: "smooth", block: "start" });
			stopFollowingAnchorRef.current();
			stopFollowingAnchorRef.current = followGrowingAnchor(element);
			flashLandedEntry(element);
			setPendingAnchor(null);
			detailHeadingRef.current?.focus({ preventScroll: true });
			return true;
		};
		if (land()) return;
		// A row behind a beta flag renders once the settings load: wait a moment for it instead of dropping the link.
		const observer = new MutationObserver(() => {
			if (land()) observer.disconnect();
		});
		observer.observe(document.body, { childList: true, subtree: true });
		const timer = window.setTimeout(() => observer.disconnect(), ANCHOR_WAIT_MS);
		return () => {
			observer.disconnect();
			window.clearTimeout(timer);
		};
		// `sections`: an anchor inside a section registered after this render still lands.
	}, [pageKey, pendingAnchor, searchQuery, sections]);

	const selectCategory = useCallback((category: SettingsCategoryId) => {
		setSearchQuery("");
		navigate({ screen: "settings", section: category }, { replace: true });
	}, [navigate]);

	const selectSearchResult = useCallback(
		(entry: SettingsRegistryEntry) => {
			setSearchQuery("");
			const inner = settingsEntryPage(entry) !== null;
			if (inner) navigate(AGENTS_SETTINGS_ROUTE, { replace: true });
			navigate({ screen: "settings", section: entry.category, anchor: entry.anchor as SettingsEntryAnchor | undefined }, { replace: !inner });
		},
		[navigate],
	);

	const returnToCategoryList = useCallback(() => {
		setSearchQuery("");
		navigate({ screen: "settings" }, { replace: true });
	}, [navigate]);

	const selectedCategory =
		visibleSettingsCategories.find((category) => category.id === activeCategory) ??
		visibleSettingsCategories[0];
	const pageTitle = agentPage === "dev3" ? DEV3_AGENT.name : agentPage ? (terminalAgent?.name ?? "") : t(selectedCategory.labelKey);
	const pageDescription = agentPage === "dev3" ? t("settings.dev3AgentSectionDesc") : agentPage ? t("settings.terminalAgentPageDesc") : t(selectedCategory.descriptionKey);
	const settingsNavigation = (
		<SettingsNavigation
			t={t}
			categories={visibleSettingsCategories}
			activeCategory={listOnly ? null : activeCategory}
			query={searchQuery}
			narrow={narrow}
			searchGroups={groupedSearchResults}
			onQueryChange={setSearchQuery}
			onCategorySelect={selectCategory}
			onSearchResult={selectSearchResult}
		/>
	);
	const settingsDetail = (
		<section
			ref={detailRef}
			className="min-w-0 min-h-0 flex-1 overflow-y-auto p-5 md:p-7"
			aria-labelledby="settings-category-title"
		>
			{narrow && (!agentPage || searchQuery.trim()) ? (
				<button
					type="button"
					onClick={returnToCategoryList}
					className="mb-5 inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm text-fg-2 hover:bg-elevated hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
				>
					<span aria-hidden="true">←</span>
					{t("settings.categoryBack")}
				</button>
			) : null}
			<div className="mx-auto w-full max-w-5xl">
				{searchQuery.trim() ? (
					<SettingsSearchResults
						t={t}
						groups={groupedSearchResults}
						onSelect={selectSearchResult}
					/>
				) : (
					<>
						<div className="mb-7">
							{agentPage ? (
								<button
									type="button"
									onClick={openAgentList}
									data-testid="settings-back-to-agents"
									className={`-ml-2 mb-2 inline-flex items-center gap-1 rounded-lg px-2 text-sm font-medium text-accent transition-colors hover:bg-accent/10 hover:text-accent-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${narrow ? "min-h-11" : "min-h-8"}`}
								>
									<span aria-hidden="true" className="rtl:rotate-180">‹</span>
									{t("settings.categoryAgents")}
								</button>
							) : null}
							<h2
								id="settings-category-title"
								ref={detailHeadingRef}
								tabIndex={-1}
								className="text-fg text-xl font-semibold tracking-tight outline-none"
							>
								{pageTitle}
							</h2>
							<p className="mt-1 text-sm text-fg-3">
								{pageDescription}
							</p>
						</div>
						{/* Body reads the same resolved id as the heading above it (§5.10
					    finding #3) — `activeCategory` alone could name a category the
					    fallback effect hasn't caught up to yet, painting one frame of
					    the wrong page under the right heading, or vice versa. */}
					{agentPage ? (
						<div className="space-y-8">
							<SettingsCategoryPage region={`agents.${agentPage}`} sections={sections} />
							{terminalAgent && hasClaudeSettings(terminalAgent) ? <SettingsCategoryPage region="agents.claude" sections={sections} /> : null}
						</div>
					) : (
						<SettingsCategoryPage region={selectedCategory.id} sections={sections} />
					)}
					</>
				)}
			</div>
		</section>
	);

	return (
		<SettingsControllerContext.Provider value={controller}>
			<div className="h-full w-full flex flex-col">
				<div className="min-h-0 flex-1 p-2 sm:p-4 md:p-6">
					<div className="h-full min-h-0 max-w-6xl mx-auto overflow-hidden flex flex-col md:flex-row bg-glass-panel border border-edge/50 rounded-2xl">
						{narrow ? (
							listOnly ? settingsNavigation : settingsDetail
						) : (
							<>
								{settingsNavigation}
								{settingsDetail}
							</>
						)}
					</div>
				</div>
			</div>
		</SettingsControllerContext.Provider>
	);
}

function SettingsNavigation({
	t,
	categories,
	activeCategory,
	query,
	narrow,
	searchGroups,
	onQueryChange,
	onCategorySelect,
	onSearchResult,
}: {
	t: TFunction;
	categories: readonly (typeof SETTINGS_CATEGORIES)[number][];
	/** Null while the list is the whole screen: nothing is open then. */
	activeCategory: SettingsCategoryId | null;
	query: string;
	narrow: boolean;
	searchGroups: ReturnType<typeof groupSettingsEntriesByCategory>;
	onQueryChange: (query: string) => void;
	onCategorySelect: (category: SettingsCategoryId) => void;
	onSearchResult: (entry: SettingsRegistryEntry) => void;
}) {
	return (
		<aside
			className={`flex min-h-0 w-full shrink-0 flex-col ${
				narrow ? "" : "md:w-64 md:border-r md:border-edge/60"
			}`}
		>
			<div className="border-b border-edge/60 p-4 md:p-5">
				<h1 className="text-fg text-2xl font-semibold tracking-tight">
					{t("settings.settingsTitle")}
				</h1>
				<p className="mt-1 text-xs text-fg-3">{t("settings.settingsDesc")}</p>
				<div className="relative mt-4">
					<label htmlFor="settings-search" className="sr-only">
						{t("settings.searchLabel")}
					</label>
					<input
						id="settings-search"
						type="search"
						value={query}
						onChange={(event) => onQueryChange(event.target.value)}
						placeholder={t("settings.searchPlaceholder")}
						className="w-full rounded-xl border border-edge bg-base px-3 py-2.5 pr-10 text-sm text-fg outline-none placeholder:text-fg-muted focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
					/>
					{query ? (
						<button
							type="button"
							onClick={() => onQueryChange("")}
							aria-label={t("settings.searchClear")}
							className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-lg text-fg-muted hover:bg-elevated hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
						>
							×
						</button>
					) : null}
				</div>
			</div>
			<nav
				aria-label={t("settings.categories")}
				className="min-h-0 flex-1 overflow-y-auto p-2"
			>
				{narrow && query.trim() ? (
					<SettingsSearchResults
						t={t}
						groups={searchGroups}
						onSelect={onSearchResult}
					/>
				) : (
					<ul className="space-y-1">
						{categories.map((category) => (
							<li key={category.id}>
								<button
									type="button"
									aria-current={
										activeCategory === category.id ? "page" : undefined
									}
									onClick={() => onCategorySelect(category.id)}
									className={`flex min-h-11 w-full items-center rounded-xl border px-3 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
										activeCategory === category.id
											? "border-accent/50 bg-accent/10 text-accent"
											: "border-transparent text-fg-2 hover:border-edge hover:bg-elevated hover:text-fg"
									}`}
								>
									{t(category.labelKey)}
									{"icon" in category && (
										<span aria-hidden="true" className="ml-auto text-base leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>
											{category.icon}
										</span>
									)}
								</button>
							</li>
						))}
					</ul>
				)}
			</nav>
		</aside>
	);
}

function SettingsSearchResults({
	t,
	groups,
	onSelect,
}: {
	t: TFunction;
	groups: ReturnType<typeof groupSettingsEntriesByCategory>;
	onSelect: (entry: SettingsRegistryEntry) => void;
}) {
	if (groups.length === 0) {
		return (
			<div className="rounded-xl border border-edge bg-glass-card p-4 text-sm text-fg-3">
				{t("settings.searchNoResults")}
			</div>
		);
	}

	return (
		<div>
			<h2 className="text-fg text-xl font-semibold tracking-tight">
				{t("settings.searchResults")}
			</h2>
			<div className="mt-5 space-y-6">
				{groups.map((group) => (
					<section key={group.category.id}>
						<h3 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
							{t(group.category.labelKey)}
						</h3>
						<div className="mt-2 space-y-2">
							{group.entries.map((entry) => (
								<button
									key={entry.id}
									type="button"
									onClick={() => onSelect(entry)}
									className="block min-h-11 w-full rounded-xl border border-edge bg-glass-card p-3 text-left transition-colors hover:border-accent/50 hover:bg-glass-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
								>
									<span className="block text-sm font-semibold text-fg">
										{t(entry.titleKey)}
									</span>
									<span className="mt-0.5 block text-xs text-fg-3">
										{t(entry.descriptionKey, { mod: modifierLabel() })}
									</span>
									<span className="mt-2 block text-micro text-fg-muted">
										{t("settings.searchResultCategory", {
											category: [t(group.category.labelKey), entryPageName(entry)].filter(Boolean).join(" → "),
										})}
									</span>
								</button>
							))}
						</div>
					</section>
				))}
			</div>
		</div>
	);
}

export default GlobalSettings;
