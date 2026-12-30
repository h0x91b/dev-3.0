import { Fragment, useState, useEffect, useRef, useCallback, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { CodingAgent, Project, Space, Task, UpdateChangelog } from "../../shared/types";
import { getTaskTitle, taskSeqLabel, ACTIVE_STATUSES, hasGitWorkflow, isBuiltinOpsProject, isSpaceSensitive, orderSpaces, spacesOfProject, orderProjectsForDisplay, projectDisplayName } from "../../shared/types";
import { routeSpaceId, type Route } from "../state";
import { useT } from "../i18n";
import { HELP_ATTRACTOR_DISMISS_EVENT } from "../help";
import { parseDisplayVersion } from "../../shared/update-channel";
import { MASK_CLASS, useProjectPrivacy } from "../sensitive-projects";
import { useSpaces } from "../useSpaces";
import { groupProjectsForSwitcher, HOME_GROUP_ID } from "../utils/spaceGroups";
import { readSwitcherCollapsed, writeSwitcherCollapsed } from "../utils/switcherCollapse";
import { digitBadgeById, digitTargets } from "../utils/digitOrder";
import { useDigitSpacesFile } from "../mixed-order-store";
import { projectLastActivityMs } from "../utils/projectActivity";
import { fuzzyScore } from "../utils/fuzzyMatch";
import { projectSearchHaystack } from "../utils/projectSearchHaystack";
import { HighlightedText } from "./PaletteShell";
import { lastProjectForSpace } from "../utils/spaceBoardMemory";
import { useCompact } from "../utils/useCompact";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { msUntilQuiet } from "../user-input-activity";
import { useUpdateDownloadProgress } from "../hooks/useUpdateDownloadProgress";
import { IDLE_RESTART_WAIT, type RestartChat } from "../../shared/restart-wait";
import { useRestartWait } from "../hooks/useRestartWait";
import { heartbeatClientId } from "../heartbeat-client";
import { api, isElectrobun } from "../rpc";
import { digitKeyLabel, isMac, isRemote } from "../utils/platform";
import { subscribeFullscreen, isFullscreenActive, isFullscreenSupported, toggleFullscreen } from "../fullscreen";
import { toast, usePinnedToastSlot } from "../toast";
import { confirm } from "../confirm";
import QuitWaitChip from "./QuitWaitChip";
import RestartDialog from "./RestartDialog";
import { CutCommands, useRestartCommands } from "./CutCommands";
import RestartBlockerList from "./RestartBlockerList";
import TmuxSessionManager from "./TmuxSessionManager";
import InlineRename from "./InlineRename";
import NativeBackendMark from "./NativeBackendMark";
import SpaceIcon from "./SpaceIcon";
import TaskTitleHoverCard from "./TaskTitleHoverCard";
import TaskBreadcrumbBadge from "./TaskBreadcrumbBadge";
import GitPullButton from "./GitPullButton";
import UpdateReadyPopover, { UpdateWhatsNew } from "./UpdateReadyPopover";
import CanaryBadge from "./CanaryBadge";
import PreventSleepToggle from "./PreventSleepToggle";
import RateLimitIndicator from "./RateLimitIndicator";
import MemoryHeadroomIndicator from "./MemoryHeadroomIndicator";
import SystemLoadRows from "./SystemLoadRows";
import AgentTrafficIndicator from "./agent-traffic/AgentTrafficIndicator";
import { OPEN_AGENT_TRAFFIC_LOG_EVENT } from "../agent-traffic-events";
import ConnectionQualityIndicator from "./ConnectionQualityIndicator";
import BottomSheet from "./BottomSheet";
import Tooltip from "./Tooltip";
import TmuxServerPill from "./TmuxServerPill";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { useProjectTerminalRunning } from "../hooks/useProjectTerminalRunning";
import { useMobileBrowser } from "../hooks/useMobileBrowser";
import { useIsControlHidden, useHiddenControls } from "../hooks/useIsControlHidden";
import { restoreControl } from "../hidden-controls";
import HideableControl from "./HideableControl";
import { HEADER_HIDEABLE_IDS, type HideableControlId } from "../hideable-controls";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";
import {
	BackIcon,
	ForwardIcon,
	HomeIcon,
	DropdownIcon,
	QuickShellIcon,
	ProjectTerminalIcon,
	RemoteQRIcon,
	AgentTrafficIcon,
	StatsIcon,
	SessionsIcon,
	LibraryIcon,
	GitHubIcon,
	ReportBugIcon,
	ChangelogIcon,
	OverflowDotsIcon,
	WrenchIcon,
	SlidersIcon,
	UpdateReadyIcon,
	HelpModeIcon,
} from "./HeaderIcons";
import { APP_SHORTCUTS, shortcutKeysFor, shortcutKeysForMode } from "../keymap";

// Single source of truth for the ⇧⌘/ combo shown on the header help button.
const HELP_MODE_SHORTCUT = APP_SHORTCUTS.find((s) => s.id === "help-mode");
// The ⇧⌘K palette advertised inside the project switcher — same registry entry
// the key handler fires on, so the printed combo cannot drift from the binding.
const GO_TO_PROJECT_SHORTCUT = APP_SHORTCUTS.find((s) => s.id === "go-to-project");

interface GlobalHeaderProps {
	route: Route;
	projects: Project[];
	tasks: Task[];
	agents: CodingAgent[];
	navigate: (route: Route) => void;
	goBack: () => void;
	goForward: () => void;
	canGoBack: boolean;
	canGoForward: boolean;
	updateVersion?: string | null;
	/** The mesh beta is open: a browser session, which has no QR button, then reaches it from the menu. */
	meshAvailable?: boolean;
	/** Counter bumped on every update announcement, including repeats of the same version. */
	updateAnnouncement?: number;
	updateChangelog?: UpdateChangelog | null;
	remoteAccessActive: boolean;
	/** False until help mode has been opened once — see `HELP_ATTRACTOR_SCREENS`. */
	helpDiscovered?: boolean;
	suppressHelpCallout?: boolean;
	/**
	 * A guided tour is running. The callout stays down while it does: the tour is
	 * already teaching, and bible §10 allows exactly one callout per screen.
	 */
	tourRunning?: boolean;
	/** "Number keys follow spaces" is on: ⌘1–⌘9 badges sit on spaces and standalone projects. */
	digitsFollowSpaces?: boolean;
}

/**
 * Screens where the header's `?` rests highlighted until help mode has been
 * opened once. Help mode is the product's only teaching channel (bible §5.4), so
 * a user who never notices the button never learns anything — these are the four
 * screens a new user actually lands on. Transient and debug screens are out: an
 * attractor there would be noise on a surface nobody is learning from.
 */
const HELP_ATTRACTOR_SCREENS: ReadonlySet<Route["screen"]> = new Set([
	"dashboard",
	"project",
	"task",
	"project-settings",
]);

interface BreadcrumbSegment {
	label: string;
	badge?: string;
	onClick?: () => void;
	isProjectDropdown?: boolean;
	/**
	 * The space level: a plain link to that space's board, never a switcher. Only
	 * the trail's tail carries a dropdown, and the space is never the tail here.
	 */
	spaceLink?: boolean;
	/** The chip names a SPACE, not a project — it wears the space glyph. */
	isSpaceSubject?: boolean;
	/** Streamer mode blurs this crumb (a space name can be a client's name). */
	masked?: boolean;
	task?: Task;
}

/** Cache TTL for project task counts (30 seconds) */
const COUNTS_CACHE_TTL = 30_000;

/** The update countdown never restarts the app sooner than this after the user's last input. */
const UPDATE_RESTART_QUIET_MS = 30_000;

/** How often the update toast re-reads remote/headless state while it is on screen. */
const RESTART_CONTEXT_POLL_MS = 5_000;

function UpdateSpinner() {
	return (
		<svg className="w-3.5 h-3.5 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
			<circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
			<path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
		</svg>
	);
}

function GlobalHeader({ route, projects, tasks, agents, navigate, goBack, goForward, canGoBack, canGoForward, updateVersion, meshAvailable = false, updateAnnouncement, updateChangelog, remoteAccessActive, helpDiscovered, tourRunning, suppressHelpCallout, digitsFollowSpaces = false }: GlobalHeaderProps) {
	const t = useT();
	const { status: downloadStatus, progress: downloadProgress } = useUpdateDownloadProgress();
	// The host holds a restart off while dev3 Agent chats work and runs it by itself after them.
	const hostWait = useRestartWait();
	const quitWaits = hostWait.source === "quit";
	// A quit that waits has a chip of its own (`QuitWaitChip`).
	const restartWait = quitWaits ? IDLE_RESTART_WAIT : hostWait;
	const waitingForAgents = restartWait.phase === "waiting" ? restartWait.working : null;
	// The chats are done and the host now waits for 30 s without typing in any window.
	const waitingForTyping = restartWait.phase === "waiting" && restartWait.typing;
	// Then unsent chat input in some window holds it: only a person agreeing to lose it lets it go sooner.
	const waitingForDrafts = restartWait.phase === "waiting" ? restartWait.drafts : 0;
	// Only dev3's own short jobs are left: they are no chat and no task.
	const waitingForOther = restartWait.phase === "waiting" && restartWait.working === 0 && restartWait.other > 0;
	const { gaveWay } = restartWait;
	/** Background commands hold the restart a person asked for, or an automatic one for ten minutes. */
	const waitsForCommands = restartWait.phase === "waiting" && restartWait.commands > 0 && (!restartWait.automatic || restartWait.forCommands);
	const waitingLabel = gaveWay
		? t(gaveWay === "typing" ? "update.gaveWayTypingBody" : gaveWay === "drafts" ? "update.gaveWayDraftsBody" : "update.gaveWayWorkBody")
		: waitingForDrafts > 0
		? t.plural("update.waitingDraftsBody", waitingForDrafts)
		: waitingForTyping ? t("update.waitingTypingBody") : waitingForOther ? t("update.waitingOtherBody") : restartWait.commands > 0 && !restartWait.automatic ? t.plural(restartWait.turnsWait ? "restart.waitingPaused" : "restart.waiting", restartWait.commands) : restartWait.forCommands ? t("update.waitingCommandsBody") : t.plural("update.waitingBody", waitingForAgents ?? 0);
	const waitingChip = gaveWay
		? t("update.gaveWayChip")
		: waitingForDrafts > 0
		? t("update.waitingDraftsChip")
		: waitingForTyping ? t("update.waitingTypingChip") : waitingForOther ? t("update.waitingOtherChip") : waitsForCommands ? t.plural("restart.waitingChip", restartWait.commands) : t.plural("update.waitingChip", waitingForAgents ?? 0);
	const highlightHelp = !helpDiscovered && !tourRunning && !suppressHelpCallout && HELP_ATTRACTOR_SCREENS.has(route.screen);
	const privacy = useProjectPrivacy();
	const { file: spacesFile } = useSpaces();
	const digitSpacesFile = useDigitSpacesFile(spacesFile);
	const compact = useCompact();
	const isNarrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	const mobileBrowser = useMobileBrowser();
	// Header hideability is capped at exactly three ids (§5.10 §2.4): agent
	// traffic, project terminal, remote-access QR. The ambient readouts and
	// tmux session manager are not hideable from here. Stats nav (a
	// non-toolbar surface) hides only via the Simplify View preset.
	const statsNavHidden = useIsControlHidden("stats-nav");
	const projectTerminalHidden = useIsControlHidden("project-terminal-button");
	const remoteAccessQrHidden = useIsControlHidden("remote-access-qr");
	const hiddenControls = useHiddenControls();
	const hiddenHeaderIds = HEADER_HIDEABLE_IDS.filter((id) => hiddenControls.has(id));
	// This page is the far end of a remote session, not the desktop window. Read
	// once: it cannot change without a reload.
	const viewedOverRemote = isRemote();
	// Live fullscreen state for the action-sheet toggle label (browser only).
	const fullscreenActive = useSyncExternalStore(subscribeFullscreen, isFullscreenActive);
	const [showActionSheet, setShowActionSheet] = useState(false);
	const [showOverflowMenu, setShowOverflowMenu] = useState(false);
	const overflowMenuRef = useRef<HTMLDivElement>(null);
	const [showUpdateDropdown, setShowUpdateDropdown] = useState(false);
	const [restarting, setRestarting] = useState(false);
	/** The dialog that names the commands a restart would cut off. */
	const [asksToCut, setAsksToCut] = useState(false);
	const { value: heldBy } = useRestartCommands(showUpdateDropdown && waitsForCommands);
	const [restartContext, setRestartContext] = useState<{ headless: boolean; remoteActive: boolean; workingTasks: number; chats?: RestartChat[] } | null>(null);
	const mountedAtRef = useRef(Date.now());
	const [showToast, setShowToast] = useState(false);
	const pinnedToastSlot = usePinnedToastSlot();
	// Seconds left before the unattended restart; `null` = no timer is running. Only a
	// running timer that ticks down to 0 may restart — a `0` that also meant "not
	// started" restarted the app the instant a postponed prompt re-opened.
	const [countdown, setCountdown] = useState<number | null>(null);
	const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
	const [showProjectDropdown, setShowProjectDropdown] = useState(false);
	// Which space to zoom out to, when the current project sits in more than one.
	const [showSpacePicker, setShowSpacePicker] = useState(false);
	const [projectTaskCounts, setProjectTaskCounts] = useState<Record<string, number>>({});
	// Switcher search: the list is long enough that scanning it stopped working.
	const [projectQuery, setProjectQuery] = useState("");
	const [switcherIndex, setSwitcherIndex] = useState(0);
	// The highlight only appears once the keyboard is driving — an unprompted
	// marker on row 0 competes with the accent row that says "you are here".
	const [switcherKeyNav, setSwitcherKeyNav] = useState(false);
	const [switcherCollapsed, setSwitcherCollapsed] = useState<Set<string>>(readSwitcherCollapsed);
	const dropdownRef = useRef<HTMLDivElement>(null);
	const projectDropdownRef = useRef<HTMLDivElement>(null);
	const activeSwitcherRowRef = useRef<HTMLButtonElement>(null);
	const countsCacheTimeRef = useRef<number>(0);
	// Last task activity per project, fetched with the counts. The open menu ranks
	// Home by ONE snapshot per opening: a first fetch may still fill an untouched
	// menu, but nothing reshuffles rows once ranked or once the user steers.
	const projectActivityRef = useRef<Record<string, number>>({});
	const [switcherActivity, setSwitcherActivity] = useState<Record<string, number>>({});
	const switcherRankFrozenRef = useRef(false);

	// Open Remote Access instantly: fetch only the local QR (never the blocking
	// tunnel-start path) so the modal opens on the first click, then flag the
	// renderer to bring the public tunnel up in the background. Awaiting a
	// tunnel handshake here is what used to make the button need several clicks.
	const openRemoteAccess = async (detail: { autoStartTunnel?: boolean; tab?: "mesh" } = { autoStartTunnel: true }) => {
		try {
			const result = await api.request.getRemoteAccessQR({ tunnel: false });
			window.dispatchEvent(
				new CustomEvent("rpc:showRemoteAccessQR", { detail: { ...result, ...detail } }),
			);
		} catch {
			// Remote access server may not be running.
		}
	};

	// Which build is on offer, read off the published version string. The toast below
	// renders its own header rather than reusing UpdateReadyPopover, so it has to split
	// the version the same way the popover does or the two disagree.
	const offeredBuild = parseDisplayVersion(updateVersion ?? "");

	// Someone is on the far end of this app right now — a connected browser, or the
	// public tunnel up. The countdown below must not run in that state: the person a
	// relaunch would cut off is exactly the one who cannot see the timer.
	const remoteEngaged = restartContext?.remoteActive === true;

	// Show the toast on every update announcement — the first one and each periodic
	// reminder for a postponed, already-downloaded version. A silent build swap changes
	// the version without an announcement, so the version is not a dependency here.
	// Keeping this separate from the timer below lets the timer stop and start on remote
	// state without re-opening a toast the user postponed.
	useEffect(() => {
		if (updateVersion && !restarting && waitingForAgents === null) setShowToast(true);
	}, [updateAnnouncement]);

	// A restart asked for elsewhere (another window, the countdown, a reload mid-wait) owns the moment: the prompt goes.
	useEffect(() => {
		if (restartWait.phase !== "idle") dismissToast();
	}, [restartWait.phase]);

	// A restart that ran after its wait has nobody awaiting it: its failure is told here, once.
	useEffect(() => {
		const failure = restartWait.failure;
		if (!failure || failure.at < mountedAtRef.current) return;
		mountedAtRef.current = failure.at + 1;
		setRestarting(false);
		toast.error(t("update.applyFailed", { error: failure.message }), { background: true, source: "update" });
	}, [restartWait.failure?.at]);

	// The 5-minute countdown itself. It exists only while the toast is up AND remote
	// access is off; flipping remote on mid-countdown stops it, flipping remote off
	// starts a fresh five minutes rather than resuming a stale one — the user only
	// just handed the machine back.
	const hasUpdate = !!updateVersion;
	useEffect(() => {
		if (!showToast || !hasUpdate) return;
		if (remoteEngaged) {
			setCountdown(null);
			return;
		}
		setCountdown(300);
		const id = setInterval(() => {
			// The restart is never sooner than 30 s after the user's last input, and the number shown stays true.
			// A countdown that reached 0 stays there: where nothing restarts on its own the button just waits.
			const quiet = Math.ceil(msUntilQuiet(UPDATE_RESTART_QUIET_MS, Date.now(), { includeAnswers: true }) / 1000);
			setCountdown((prev) => (prev === null || prev === 0 ? prev : Math.max(0, prev - 1, quiet)));
		}, 1000);
		countdownRef.current = id;
		return () => {
			clearInterval(id);
			if (countdownRef.current === id) countdownRef.current = null;
		};
	}, [showToast, hasUpdate, updateAnnouncement, remoteEngaged]);

	// Auto-restart when countdown reaches 0.
	//
	// NEVER ON A HEADLESS BOX. On the desktop, whoever ignored the toast for five
	// minutes is sitting at the machine and a relaunch costs them a window. On a
	// `dev3 remote` server the same countdown would restart the box from a tab left
	// open on a phone — which is the exact moment the quiet-window policy says not to,
	// because a connected browser means someone is looking at it. There, updating is
	// either a deliberate tap or the server's own decision once the box goes quiet.
	// `=== false`, NOT `!== true`: the "we do not know yet" state must not auto-restart.
	// `restartContext` starts null and the fetch below sets it back to null on any
	// failure, so `!== true` treated an RPC error — or the race before it resolves —
	// as "this is a desktop", which is exactly how a phone tab could restart a remote
	// server unattended. Not knowing means not restarting; the button still works.
	useEffect(() => {
		if (countdown === 0 && showToast && restartContext?.headless === false && !remoteEngaged) {
			// The context may have resolved after the user started typing: wait out the quiet window instead.
			const quietMs = msUntilQuiet(UPDATE_RESTART_QUIET_MS, Date.now(), { includeAnswers: true });
			if (quietMs > 0) {
				setCountdown(Math.ceil(quietMs / 1000));
				return;
			}
			if (countdownRef.current) clearInterval(countdownRef.current);
			// Consume the expiry: a later re-render (the 5 s context poll) must not fire it again.
			setCountdown(null);
			handleRestart(true);
		}
	}, [countdown, showToast, restartContext, remoteEngaged]);

	// What a restart would interrupt, and whether anyone is reaching this app remotely.
	// Re-read on a slow tick WHILE THE TOAST IS UP, because the remote half of it gates
	// an unattended restart: a phone that connects during those five minutes has to stop
	// the timer, and a tunnel the user shuts down has to release it. Once the toast is
	// gone it is read again whenever the popover opens, and kept fresh there: its counts and rows must be true now.
	useEffect(() => {
		if (!updateVersion) return;
		let cancelled = false;
		const read = () => api.request.getUpdateRestartContext()
			.then((ctx) => { if (!cancelled) setRestartContext(ctx); })
			.catch(() => { if (!cancelled) setRestartContext(null); });
		read();
		if (!showToast && !showUpdateDropdown) return () => { cancelled = true; };
		const id = setInterval(read, RESTART_CONTEXT_POLL_MS);
		return () => { cancelled = true; clearInterval(id); };
	}, [updateVersion, showToast, showUpdateDropdown]);

	// Close whichever header dropdown is open on Escape.
	useEscapeKey(
		() => {
			if (showProjectDropdown) setShowProjectDropdown(false);
			if (showUpdateDropdown) setShowUpdateDropdown(false);
			if (showOverflowMenu) setShowOverflowMenu(false);
		},
		{ enabled: showUpdateDropdown || showProjectDropdown || showOverflowMenu },
	);
	// Close dropdowns on outside click
	useEffect(() => {
		if (!showUpdateDropdown && !showProjectDropdown && !showOverflowMenu) return;
		function handleClick(e: MouseEvent) {
			// A row's flyout (memory breakdown, the chats holding a restart) is portaled
			// to <body>, a sheet on narrow, so it is "outside" by DOM — without this
			// exemption the first click inside it closed the panel and unmounted both.
			const inFlyout = (e.target as Element | null)?.closest?.("[data-header-flyout], [data-bottom-sheet]") != null;
			if (showUpdateDropdown && dropdownRef.current && !dropdownRef.current.contains(e.target as Node) && !inFlyout) {
				setShowUpdateDropdown(false);
			}
			if (showProjectDropdown && projectDropdownRef.current && !projectDropdownRef.current.contains(e.target as Node)) {
				setShowProjectDropdown(false);
			}
			if (showSpacePicker && projectDropdownRef.current && !projectDropdownRef.current.contains(e.target as Node)) {
				setShowSpacePicker(false);
			}
			if (showOverflowMenu && overflowMenuRef.current && !overflowMenuRef.current.contains(e.target as Node) && !inFlyout) {
				setShowOverflowMenu(false);
			}
		}
		// Capture phase: a click landing on a surface that stops mousedown from
		// bubbling (a task card, the terminal) never reaches a bubble-phase document
		// listener, which left the menu open until the trigger was clicked again.
		document.addEventListener("mousedown", handleClick, true);
		return () => {
			document.removeEventListener("mousedown", handleClick, true);
		};
	}, [showUpdateDropdown, showProjectDropdown, showOverflowMenu]);

	// Close the overflow menu when leaving compact mode or changing route
	useEffect(() => {
		if (!compact) setShowOverflowMenu(false);
	}, [compact]);

	// Close the narrow action sheet when the viewport widens out of narrow mode.
	useEffect(() => {
		if (!isNarrow) setShowActionSheet(false);
	}, [isNarrow]);

	useEffect(() => {
		setShowOverflowMenu(false);
		// Navigating from inside the narrow action sheet (e.g. tapping a tmux
		// session) dismisses the sheet too — the row handlers close it directly,
		// but tmux navigates on its own, so close it here for that path.
		setShowActionSheet(false);
	}, [route]);

	// Fetch active task counts when project dropdown opens (with cache)
	useEffect(() => {
		if (!showProjectDropdown) return;
		// Skip fetch if cache is still fresh
		if (Date.now() - countsCacheTimeRef.current < COUNTS_CACHE_TTL) return;
		let cancelled = false;
		async function fetchCounts() {
			const counts: Record<string, number> = {};
			const activity: Record<string, number> = {};
			await Promise.all(
				projects.filter((p) => !p.deleted).map(async (p) => {
					try {
						const fetchedTasks = await api.request.getTasks({ projectId: p.id });
						counts[p.id] = fetchedTasks.filter((ft) => ACTIVE_STATUSES.includes(ft.status)).length;
						activity[p.id] = projectLastActivityMs(fetchedTasks);
					} catch {
						counts[p.id] = 0;
					}
				}),
			);
			if (!cancelled) {
				setProjectTaskCounts(counts);
				projectActivityRef.current = activity;
				if (!switcherRankFrozenRef.current) {
					switcherRankFrozenRef.current = true;
					setSwitcherActivity(activity);
				}
				countsCacheTimeRef.current = Date.now();
			}
		}
		fetchCounts();
		return () => { cancelled = true; };
	}, [showProjectDropdown, projects]);

	// Close project dropdown on route change
	useEffect(() => {
		setShowProjectDropdown(false);
	}, [route]);

	// Every opening starts from a clean query: a stale filter from last time reads
	// as "half my projects are gone".
	useEffect(() => {
		if (!showProjectDropdown) return;
		setProjectQuery("");
		setSwitcherIndex(0);
		setSwitcherKeyNav(false);
		switcherRankFrozenRef.current = Object.keys(projectActivityRef.current).length > 0;
		setSwitcherActivity(projectActivityRef.current);
	}, [showProjectDropdown]);

	// While the click-time download runs the button names the percent, afterwards the restart.
	const downloadLabel =
		typeof downloadProgress === "number" && downloadProgress > 0
			? t("update.downloadingPercent", { percent: String(downloadProgress) })
			: t("update.downloading");
	const busyLabel = downloadStatus === "downloading" ? downloadLabel : t("update.restarting");
	// Another window's restart, or this one's once the wait is over: the chip says it runs.
	const restartRuns = restarting || restartWait.phase === "restarting";

	// On a phone the header has no room for a sentence: the wait is a spinner with the number of chats, and the popover tells the rest.
	const waitingChipText = isNarrow ? (waitsForCommands ? String(restartWait.commands) : waitingForAgents ? String(waitingForAgents) : null) : waitingChip;
	const chipText = restartRuns ? busyLabel : waitingForAgents !== null ? waitingChipText : t("update.readyLabel");

	// Closing the prompt by any route — X, Postpone, "see all changes" — postpones:
	// the timer is cancelled, and only the next announcement brings the prompt back.
	function dismissToast() {
		setShowToast(false);
		setCountdown(null);
		if (countdownRef.current) {
			clearInterval(countdownRef.current);
			countdownRef.current = null;
		}
	}

	/** A click on Restart: a dialog first when it would cut off commands of the agents, else the restart. */
	async function askToRestart() {
		if (restarting || (waitingForAgents !== null && !restartWait.automatic)) return;
		// Without an answer the restart itself still waits for whatever runs.
		const running = await Promise.resolve(api.request.getRestartCommands?.()).catch(() => null);
		if (!running?.commands.length) return handleRestart();
		dismissToast();
		setShowUpdateDropdown(false);
		setAsksToCut(true);
	}

	/** `cutCommands`: restart now and cut off these commands, which the user saw named. */
	async function handleRestart(automatic = false, cutCommands?: string[]) {
		if (restarting || (waitingForAgents !== null && !cutCommands && (automatic || !restartWait.automatic))) return;
		setAsksToCut(false);
		setRestarting(true);
		dismissToast();
		setShowUpdateDropdown(false);
		try {
			// Belt-and-suspenders: the route is already persisted (debounced) on
			// every navigation, but flush the exact current route synchronously
			// here so an update triggered right after a navigation still restores
			// to the correct surface.
			await api.request.saveLastRoute({ route: JSON.stringify(route) });
			const outcome = await api.request.applyUpdate(cutCommands ? { cutCommands } : { automatic });
			// dev3 Agent chats are working: the host restarts once they finish, the chip follows it.
			// The chip then follows the host's state: waiting, or the restart already under way.
			if (outcome && typeof outcome.waiting === "number") {
				setRestarting(false);
				if (automatic) return;
				if ((outcome.drafts ?? 0) > 0) await askToDiscardDrafts(outcome.drafts ?? 0);
				else if ((outcome.commands ?? 0) > 0) toast.info(t.plural(cutCommands ? "restart.waitingPaused" : "restart.waiting", outcome.commands ?? 0), { source: "update" });
				else if (outcome.waiting > 0) toast.info(t.plural("update.waitingBody", outcome.waiting), { source: "update" });
				return;
			}
			// Installed, but this process is not being replaced (a foreground headless
			// server has nothing to relaunch it). Stop pretending a restart is coming.
			if (outcome && !outcome.restarting) {
				setRestarting(false);
				toast.info(outcome.message ?? t("update.installedNoRestart"), { source: "update" });
			}
		} catch (err) {
			setRestarting(false);
			toast.error(t("update.applyFailed", { error: String(err) }), { source: "update" });
		}
	}

	/** Only a person can let a restart drop unsent drafts, and only those there are now: later input holds it again. */
	async function askToDiscardDrafts(count: number) {
		const agreed = await confirm({
			title: t("update.discardDraftsTitle"),
			message: t.plural("update.discardDraftsBody", count),
			confirmLabel: t("update.discardDraftsConfirm"),
			cancelLabel: t("update.discardDraftsKeep"),
			danger: true,
			focusCancel: true,
		});
		if (!agreed) return;
		try {
			await api.request.discardDraftsAndRestart({ clientId: heartbeatClientId() ?? undefined });
		} catch (err) {
			toast.error(t("update.applyFailed", { error: String(err) }), { source: "update" });
		}
	}

	async function cancelRestart() {
		try {
			const { cancelled } = await api.request.cancelPendingRestart();
			if (cancelled) toast.info(t("update.restartCancelled"), { source: "update" });
		} catch (err) {
			toast.error(String(err), { source: "update" });
		}
	}

	const handleProjectNameClick = useCallback(() => {
		if (!("projectId" in route)) return;
		// Navigate to project board (clears activeTaskId / returns from settings/task)
		navigate({ screen: "project", projectId: route.projectId });
	}, [route, navigate]);

	// Every task of one variant group, same source the ⇧⌘[ / ⇧⌘] cycling reads.
	const variantGroupFor = useCallback(
		(task: Task) => (task.groupId ? tasks.filter((candidate) => candidate.groupId === task.groupId) : [task]),
		[tasks],
	);

	const currentProjectId = "projectId" in route ? route.projectId : null;
	const openSessions = () => navigate(currentProjectId ? { screen: "sessions", scopeProjectId: currentProjectId } : { screen: "sessions" });
	const openLibrary = () => navigate(currentProjectId ? { screen: "library", scopeProjectId: currentProjectId } : { screen: "library" });
	const sensitiveProjectIds = new Set(projects.filter((p) => p.sensitive).map((p) => p.id));
	// ---- The space level of the trail, and the way up to it ----
	// The space the user came THROUGH rides on the route (board and task routes
	// alike), so the trail can state the level instead of implying it.
	const routeSpace = routeSpaceId(route);
	const currentSpace = routeSpace ? spacesFile.spaces.find((sp) => sp.id === routeSpace && !sp.deleted) ?? null : null;
	/** The board whose SUBJECT is the space: there the chip names the space itself. */
	const onSpaceBoard = !!currentSpace && route.screen === "project" && !route.activeTaskId && !route.taskView;
	/** The chip always names the trail's tail — the space above, a project here. */
	const projectIsChipSubject = "projectId" in route && !onSpaceBoard;
	// The unified-board control sits wherever a project is the chip's subject, and
	// it offers the project's OWN memberships — not the route's space. Whether it
	// asks depends on one thing only: whether there is anything to ask about. Two
	// spaces means two possible boards, so it asks even when the user already came
	// through one of them (from `AI` the other board is exactly what you cannot
	// reach otherwise); one space means one destination, so it just goes. Keying it
	// on the route instead made the menu appear and vanish for no visible reason.
	const zoomOutSpaces = !currentProjectId || !projectIsChipSubject
		? []
		: orderSpaces(spacesOfProject(spacesFile.spaces, currentProjectId), spacesFile.order);

	const zoomOutTo = useCallback((spaceId: string) => {
		setShowSpacePicker(false);
		if (!currentProjectId) return;
		navigate({ screen: "project", projectId: currentProjectId, spaceId });
	}, [currentProjectId, navigate]);

	// The keyboard path (⇧⌘U) is the button's own behaviour, dispatched here so
	// there is exactly one rule for "one space → go, several → ask".
	useEffect(() => {
		function onZoomOut() {
			if (zoomOutSpaces.length === 0) return;
			if (zoomOutSpaces.length === 1) zoomOutTo(zoomOutSpaces[0].id);
			else setShowSpacePicker(true);
		}
		window.addEventListener("dev3:zoomOutToSpace", onZoomOut);
		return () => window.removeEventListener("dev3:zoomOutToSpace", onZoomOut);
	}, [zoomOutSpaces, zoomOutTo]);

	const segments: BreadcrumbSegment[] = [];

	// App name — always present
	segments.push({
		label: "dev-3.0",
		onClick:
			route.screen !== "dashboard"
				? () => navigate({ screen: "dashboard" })
				: undefined,
	});

	// Project name — when inside a project
	// Text click navigates to project board; chevron toggles dropdown
	if ("projectId" in route) {
		const project = projects.find((p) => p.id === route.projectId);
		if (project) {
			// Clickable when not already on the kanban board (no activeTaskId, not in task/activity view)
			const isOnKanban = route.screen === "project" && !route.activeTaskId && !route.taskView;
			const projectNameOnClick = !isOnKanban ? handleProjectNameClick : undefined;
			// A space board is about the space, so the chip names it — a rename lands
			// here and nowhere else, which is why a rename never moves the user. One
			// level deeper the chip names the project and the space walks in front of
			// it as a plain link: the level the user came through, stated rather than
			// remembered, which is what makes the way back up obvious.
			if (currentSpace && !onSpaceBoard) {
				segments.push({
					label: currentSpace.name,
					spaceLink: true,
					onClick: () => zoomOutTo(currentSpace.id),
					masked: isSpaceSensitive(currentSpace, sensitiveProjectIds),
				});
			}
			segments.push({
				label: onSpaceBoard ? currentSpace.name : projectDisplayName(project, t("ops.boardName")),
				isProjectDropdown: true,
				// A chip naming a space wears the space glyph, the same one the
				// dropdown's group headings carry. Without it `AI` in a chip is
				// indistinguishable from a project called AI.
				isSpaceSubject: !!onSpaceBoard,
				onClick: onSpaceBoard ? undefined : projectNameOnClick,
				masked: onSpaceBoard ? isSpaceSensitive(currentSpace, sensitiveProjectIds) : false,
			});
		}
	}

	// Project terminal breadcrumb segment
	if (route.screen === "project-terminal") {
		segments.push({ label: t("projectTerminal.label") });
	}

	// Task segment for split view
	const openTaskId = route.screen === "task" ? route.taskId : route.screen === "project" ? route.activeTaskId : undefined;
	const openTask = openTaskId ? tasks.find((t) => t.id === openTaskId) : undefined;
	if (route.screen === "project" && openTask) {
		segments.push({ badge: `#${taskSeqLabel(openTask)}`, label: getTaskTitle(openTask), task: openTask });
	}

	// Last segment — screen-specific
	if (route.screen === "task") {
		if (openTask) {
			segments.push({ badge: `#${taskSeqLabel(openTask)}`, label: getTaskTitle(openTask), task: openTask });
		} else {
			segments.push({ label: t("header.task") });
		}
	} else if (route.screen === "project-settings") {
		segments.push({ label: t("header.settings") });
	} else if (route.screen === "settings") {
		segments.push({ label: t("header.settings") });
	} else if (route.screen === "changelog") {
		segments.push({ label: t("header.changelog") });
	} else if (route.screen === "agent-traffic") {
		// A global screen, so the tail names it and nothing claims a project — the
		// route's scope seed is a filter on the screen, not a location.
		segments.push({ label: t("traffic.label") });
	} else if (route.screen === "sessions") {
		// Same as traffic: the scope project is a filter on the screen, not a location.
		segments.push({ label: t("sessions.title") });
	} else if (route.screen === "library") {
		segments.push({ label: t("library.title") });
	} else if (route.screen === "gauge-demo") {
		segments.push({ label: t("gaugeDemo.title") });
	} else if (route.screen === "native-pane-layout-lab") {
		segments.push({ label: t("nativePaneLab.title") });
	}

	// Virtual ("Operations") boards have no git repo — the project-level git
	// affordances (Pull) are meaningless and must be hidden.
	const currentProject = currentProjectId ? projects.find((p) => p.id === currentProjectId) : undefined;
	const isVirtualProject = currentProject?.kind === "virtual";
	// Read only while the Repo button renders (same conditions as its JSX below).
	const repoButtonShown = "projectId" in route && !!currentProject && !isVirtualProject && !isNarrow && !projectTerminalHidden;
	const repoShellRunning = useProjectTerminalRunning(repoButtonShown ? currentProject.id : null, route.screen);
	// Off the Repo screen, a dot says Back to Board left its shell running.
	const showRepoRunningDot = repoShellRunning && route.screen !== "project-terminal";
	// Pull belongs to the git workflow, which a project can also switch off.
	const showGitPull = !!currentProject && hasGitWorkflow(currentProject);
	// Built-in Operations board pinned first; ⌘0 jumps to it, ⌘1-9 to the rest.
	const availableProjects = orderProjectsForDisplay(projects.filter((p) => !p.deleted));

	// The switcher's group headings are the other way in: the space they name is
	// itself a board, so the heading opens it instead of only labelling rows. The
	// route anchors on a member — the one last used there, else the first listed.
	const openSpaceBoardFromSwitcher = useCallback((space: Space) => {
		const members = space.projectIds.filter((id) => availableProjects.some((p) => p.id === id));
		if (members.length === 0) return;
		const remembered = lastProjectForSpace(space.id);
		setShowProjectDropdown(false);
		navigate({ screen: "project", projectId: remembered && members.includes(remembered) ? remembered : members[0], spaceId: space.id });
	}, [availableProjects, navigate]);
	// ⌘N badges come from the shared digit list, so they keep matching the shortcut
	// once spaces regroup the rows (same source as the ⇧⌘K palette's badges).
	const switcherShortcutById: Record<string, string> = digitBadgeById(digitTargets(projects, digitSpacesFile, digitsFollowSpaces));
	for (const p of availableProjects) if (isBuiltinOpsProject(p)) switcherShortcutById[p.id] = "0";
	// Spaces group the switcher exactly as they group the dashboard, except the
	// current project's own space is hoisted first. null = no space holds a
	// visible project, and the flat list below stays byte-identical to today's.
	const switcherGroups = groupProjectsForSwitcher(availableProjects, spacesFile, currentProjectId, switcherActivity);

	// ---- The switcher's search ----
	// Same matcher and same haystack as the ⇧⌘K palette (name first, then the
	// project's space names), so typing the same letters in either place picks the
	// same project. Filter only — never re-rank: the rows keep their space grouping,
	// which is the whole grammar of this menu.
	const switcherSearching = projectQuery.trim().length > 0;
	function switcherMatch(p: Project): { matched: boolean; indices: number[] } {
		const name = projectDisplayName(p, t("ops.boardName"));
		if (!switcherSearching) return { matched: true, indices: [] };
		const haystack = isBuiltinOpsProject(p) ? name : projectSearchHaystack(name, spacesFile.spaces, p.id);
		const hit = fuzzyScore(projectQuery, haystack);
		// A match may land in the space-name tail; only the name is rendered here.
		return { matched: hit.matched, indices: hit.indices.filter((i) => i < name.length) };
	}
	const switcherBuiltins = availableProjects.filter((p) => isBuiltinOpsProject(p) && switcherMatch(p).matched);
	const switcherFilteredGroups = switcherGroups === null
		? null
		: switcherGroups
			.map((group) => ({ ...group, projects: group.projects.filter((p) => switcherMatch(p).matched) }))
			// A group survives an empty result only when nothing is being searched:
			// an untouched menu keeps its shape, a filtered one shows only hits.
			.filter((group) => !switcherSearching || group.projects.length > 0)
			.map((group) => {
				const id = group.space?.id ?? HOME_GROUP_ID;
				// The group holding the current project never folds: "you are here"
				// must stay on screen. A search shows every hit, folded or not.
				const pinnedOpen = !!currentProjectId && group.projects.some((p) => p.id === currentProjectId);
				const foldable = !switcherSearching && !pinnedOpen;
				return { ...group, id, pinnedOpen, foldable, collapsed: foldable && switcherCollapsed.has(id) };
			});
	function toggleSwitcherGroup(id: string) {
		setSwitcherCollapsed((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			writeSwitcherCollapsed(next);
			return next;
		});
	}
	/** Visible rows in render order — what ↑/↓ walks and ⏎ commits. */
	const switcherRows: { project: Project; keyPrefix: string }[] = switcherFilteredGroups === null
		? availableProjects.filter((p) => switcherMatch(p).matched).map((project) => ({ project, keyPrefix: "flat" }))
		: [
				...switcherBuiltins.map((project) => ({ project, keyPrefix: "builtin" })),
				...switcherFilteredGroups.flatMap((group) =>
					group.collapsed ? [] : group.projects.map((project) => ({ project, keyPrefix: group.id })),
				),
			];
	const switcherActive = switcherRows.length === 0 ? -1 : Math.min(switcherIndex, switcherRows.length - 1);
	/** `<space>:<project>` → its position in `switcherRows`; a project in two spaces has two. */
	const switcherRowIndex = new Map(switcherRows.map((row, i) => [`${row.keyPrefix}:${row.project.id}`, i]));

	const openQuickSwitchPalette = useCallback(() => {
		setShowProjectDropdown(false);
		window.dispatchEvent(new CustomEvent("menu:open-project-switch"));
	}, []);

	// Keep the keyboard-driven row in view inside the scrolling menu.
	useEffect(() => {
		if (!switcherKeyNav) return;
		activeSwitcherRowRef.current?.scrollIntoView({ block: "nearest" });
	}, [switcherKeyNav, switcherActive]);

	function handleSwitcherSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			if (switcherRows.length === 0) return;
			switcherRankFrozenRef.current = true;
			setSwitcherKeyNav(true);
			const step = e.key === "ArrowDown" ? 1 : -1;
			setSwitcherIndex((switcherActive + step + switcherRows.length) % switcherRows.length);
		} else if (e.key === "Enter") {
			e.preventDefault();
			const target = switcherRows[switcherActive];
			if (!target) return;
			setShowProjectDropdown(false);
			navigate({ screen: "project", projectId: target.project.id });
		}
	}

	// One switcher row. `keyPrefix` disambiguates a project that belongs to
	// several spaces and therefore renders under each of them — and it is also what
	// decides which of those copies reads as "you are here": the one filed under the
	// space the user actually came through. Lighting up both said the user was in
	// two places at once. With no space on the route there is no basis to choose, so
	// every copy is marked, which is the honest answer rather than a guess.
	function renderSwitcherRow(p: Project, keyPrefix: string, rowIndex: number) {
		const isCurrent = currentProjectId === p.id && (routeSpace === null || keyPrefix === routeSpace);
		const count = projectTaskCounts[p.id];
		const isBuiltin = isBuiltinOpsProject(p);
		const locked = privacy.isLocked(p);
		const shortcutLabel = switcherShortcutById[p.id];
		const highlighted = switcherKeyNav && rowIndex === switcherActive;
		const { indices } = switcherMatch(p);
		const label = projectDisplayName(p, t("ops.boardName"));
		return (
			<button
				key={`${keyPrefix}:${p.id}`}
				ref={highlighted ? activeSwitcherRowRef : undefined}
				data-testid="switcher-row"
				aria-disabled={locked || undefined}
				title={locked ? t("streamer.projectLocked") : undefined}
				onClick={() => {
					setShowProjectDropdown(false);
					navigate({ screen: "project", projectId: p.id });
				}}
				className={`w-full text-left px-3 py-2 flex items-center gap-2 transition-colors ${
					isCurrent ? "bg-accent/10 text-accent" : "text-fg-2 hover:bg-overlay-hover hover:text-fg"
				} ${highlighted ? "ring-1 ring-inset ring-accent/60 bg-overlay-hover" : ""}`}
			>
				{isBuiltin && (
					<span className="text-accent flex-shrink-0 text-sm-plus" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{"\u{F0E7}"}</span>
				)}
				{locked && (
					<span aria-hidden="true" className="text-fg-muted flex-shrink-0 text-sm-plus" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{"\u{F033E}"}</span>
				)}
				<span className={`truncate text-sm flex-1 ${privacy.maskClass(p)}`}>
					<HighlightedText text={label} indices={indices} />
				</span>
				{isBuiltin && (
					<span className="flex-shrink-0 px-1 py-0.5 rounded bg-raised text-fg-3 text-nano font-medium uppercase tracking-wide">{t("ops.badgeSystem")}</span>
				)}
				<span className="text-micro text-fg-muted flex-shrink-0">
					{count != null
						? count > 0
							? t.plural("header.activeTaskCount", count)
							: t("header.noActiveTasks")
						: ""}
				</span>
				{shortcutLabel && (
					<kbd className="flex-shrink-0 inline-flex items-center gap-0.5 text-dense text-fg-muted/60 font-mono">
						{digitKeyLabel(shortcutLabel)}
					</kbd>
				)}
			</button>
		);
	}

	// The fold control left of a group heading. A group that cannot fold right now
	// (it holds the current project, or a search is showing every hit) keeps the
	// chevron in place, inert, so the headings stay aligned and the reason is a hover away.
	function renderSwitcherGroupChevron(group: { id: string; collapsed: boolean; foldable: boolean; pinnedOpen: boolean }) {
		const label = group.collapsed ? t("header.switcherExpandGroup") : t("header.switcherCollapseGroup");
		const reason = group.foldable ? label : group.pinnedOpen ? t("header.switcherGroupPinnedOpen") : t("header.switcherGroupSearchOpen");
		return (
			<button
				type="button"
				aria-expanded={!group.collapsed}
				aria-controls={group.collapsed ? undefined : `switcher-group-${group.id}`}
				aria-disabled={!group.foldable || undefined}
				aria-label={label}
				title={reason}
				onClick={() => { if (group.foldable) toggleSwitcherGroup(group.id); }}
				className={`ml-1 mb-1 w-5 h-5 flex-shrink-0 inline-flex items-center justify-center rounded text-fg-muted transition-colors ${
					group.foldable ? "hover:bg-overlay-hover hover:text-fg-3" : "opacity-40 cursor-default"
				}`}
				data-testid={`switcher-group-toggle-${group.id}`}
			>
				<svg
					aria-hidden="true"
					focusable="false"
					className={`w-3 h-3 transition-transform ${group.collapsed ? "-rotate-90" : ""}`}
					fill="none"
					stroke="currentColor"
					viewBox="0 0 24 24"
				>
					<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
				</svg>
			</button>
		);
	}

	// Narrow viewport: the simple, dispatch-style right-cluster actions fold into
	// a single kebab → BottomSheet. The Command Palette gets a touch entry here
	// (it is otherwise keyboard-only, and the native menu is absent in remote).
	// Stateful widgets (prevent-sleep, git pull, tmux, update indicator) stay inline.
	const headerSheetRows: { key: string; label: string; run: () => void }[] = isNarrow
		? [
				{ key: "palette", label: t("header.commandPalette"), run: () => window.dispatchEvent(new CustomEvent("menu:open-command-palette")) },
				// Help mode's keyboard entry (⇧⌘/) and the native Help menu are both
				// dead on touch/remote — the kebab is its touch-reachability path.
				{ key: "helpMode", label: t("keymap.shortcut.helpMode"), run: () => window.dispatchEvent(new CustomEvent("menu:enter-help-mode")) },
				{ key: "quickShell", label: t("quickShell.open"), run: () => window.dispatchEvent(new CustomEvent("menu:open-quick-shell")) },
				// Browser-only: element fullscreen is meaningless inside the
				// Electrobun shell (it has native window fullscreen). On mobile this
				// complements the first-tap auto-engage (see fullscreen.ts). Hidden
				// where the API doesn't exist (iPhone Safari) — a dead row otherwise.
				...(!isElectrobun && isFullscreenSupported()
					? [{
							key: "fullscreen",
							label: fullscreenActive ? t("header.exitFullscreen") : t("header.fullscreen"),
							run: () => { void toggleFullscreen(); },
						}]
					: []),
				...(currentProjectId && !isVirtualProject
					? [{
							key: "projectTerminal",
							// The sheet has room and no tooltip — keep the full descriptive name
							// there; the inline header button uses the short "Terminal" label.
							label: t("projectTerminal.label"),
							run: () =>
								route.screen === "project-terminal"
									? navigate({ screen: "project", projectId: currentProjectId })
									: navigate({ screen: "project-terminal", projectId: currentProjectId }),
						}]
					: []),
				{
					key: "remote",
					label: t("header.remoteAccessLabel"),
					run: () => { void openRemoteAccess(); },
				},
				// The strip inside the usage sheet links here too, but only once sessions exist;
				// the screen is a destination, so the sheet carries a row for it like Changelog.
				...(route.screen !== "sessions" ? [{ key: "sessions", label: t("sessions.title"), run: openSessions }] : []),
				...(route.screen !== "library" ? [{ key: "library", label: t("library.title"), run: openLibrary }] : []),
				...(route.screen !== "changelog" ? [{ key: "changelog", label: t("header.changelogLabel"), run: () => navigate({ screen: "changelog" }) }] : []),
				{ key: "website", label: t("header.githubLabel"), run: () => window.open("https://h0x91b.github.io/dev-3.0/", "_blank") },
				{ key: "report", label: t("header.reportLabel"), run: () => window.open("https://github.com/h0x91b/dev-3.0/issues", "_blank") },
				...(currentProjectId && route.screen !== "project-settings"
					? [{ key: "projectSettings", label: t("header.projectSettings"), run: () => navigate({ screen: "project-settings", projectId: currentProjectId }) }]
					: []),
				...(route.screen !== "settings" ? [{ key: "settings", label: t("header.settingsLabel"), run: () => navigate({ screen: "settings" }) }] : []),
			]
		: [];

	return (
		<>
		<div className={`relative z-30 flex items-center justify-between px-2.5 py-2.5 border-b border-edge flex-shrink-0 ${mobileBrowser ? "bg-base" : "glass-header"}`} data-collapse-on-compose>
			{/* Breadcrumbs */}
			<nav className="flex items-center gap-2 text-sm min-w-0" aria-label={t("nav.appHeader")}>
				{/* Back / forward navigation — segmented history control (Safari toolbar style).
					    Both halves centre their glyph explicitly: on a coarse pointer the 24px
					    touch floor grows the box past its padding, and content that is not
					    centred then parks at the left edge. */}
				<div className="flex items-stretch flex-shrink-0 -ml-1.5 rounded-md border border-edge bg-raised overflow-hidden">
					<Tooltip content={t("header.navBack")} detail={t("ttip.header.navBack")}>
						<button
							onClick={goBack}
							disabled={!canGoBack}
							className={`header-anim px-1.5 py-[5px] inline-flex items-center justify-center transition-colors ${
								canGoBack
									? "text-fg-3 hover:text-fg hover:bg-elevated"
									: "text-fg-muted/40 cursor-default"
							}`}
							aria-label={t("header.navBack")}
						>
							<BackIcon className="w-3.5 h-3.5 block" />
						</button>
				</Tooltip>
					<span className="w-px self-stretch bg-edge" aria-hidden="true" />
					<Tooltip content={t("header.navForward")} detail={t("ttip.header.navForward")}>
						<button
							onClick={goForward}
							disabled={!canGoForward}
							className={`header-anim px-1.5 py-[5px] inline-flex items-center justify-center transition-colors ${
								canGoForward
									? "text-fg-3 hover:text-fg hover:bg-elevated"
									: "text-fg-muted/40 cursor-default"
							}`}
							aria-label={t("header.navForward")}
						>
							<ForwardIcon className="w-3.5 h-3.5 block" />
						</button>
				</Tooltip>
				</div>
				{segments.map((seg, i) => (
					<Fragment key={i}>
						{i > 0 && (
							<span className="text-fg-muted flex-shrink-0">
								/
							</span>
						)}
						{i === 0 ? (
							seg.onClick ? (
								<button
									onClick={seg.onClick}
									className="header-anim flex items-center gap-1.5 text-accent hover:text-accent-emphasis transition-colors flex-shrink-0"
								>
									<HomeIcon className="w-3.5 h-3.5 flex-shrink-0" />
									<span className="font-mono font-semibold text-xs tracking-wide">{seg.label}</span>
								</button>
							) : (
								<span className="flex items-center gap-1.5 text-accent flex-shrink-0">
									<HomeIcon className="w-3.5 h-3.5 flex-shrink-0" />
									<span className="font-mono font-semibold text-xs tracking-wide">{seg.label}</span>
								</span>
							)
						) : seg.isProjectDropdown ? (
							<div className="relative min-w-0 md:flex-shrink-0" ref={projectDropdownRef}>
								{/* Segmented control, same grammar as the back/forward pair on the
								    left: name half opens the board, chevron half opens the switcher. */}
								<div className="flex items-stretch min-w-0 rounded-md border border-edge bg-raised overflow-hidden">
									{seg.onClick ? (
										<button
											onClick={seg.onClick}
											className={`header-anim px-2 py-[3px] min-w-0 text-accent hover:text-accent-emphasis hover:bg-elevated transition-colors truncate ${seg.masked ? MASK_CLASS : ""}`}
										>
											{seg.label}
										</button>
									) : (
										<span className="px-2 py-[3px] min-w-0 flex items-center gap-1.5 text-fg font-semibold">
											{seg.isSpaceSubject && <SpaceIcon className="w-3.5 h-3.5 flex-shrink-0 text-accent/90" />}
											<span className={`truncate ${seg.masked ? MASK_CLASS : ""}`}>{seg.label}</span>
										</span>
									)}
									<span className="w-px self-stretch bg-edge flex-shrink-0" aria-hidden="true" />
									<Tooltip content={t("header.switchProject")} detail={t("ttip.header.switchProject")}>
										<button
											onClick={() => setShowProjectDropdown((v) => !v)}
											aria-haspopup="menu"
											aria-expanded={showProjectDropdown}
											className={`header-anim px-1.5 py-[3px] flex flex-shrink-0 items-center justify-center transition-colors ${
												showProjectDropdown ? "text-fg bg-elevated" : "text-fg-3 hover:text-fg hover:bg-elevated"
											}`}
											aria-label={t("header.switchProject")}
											data-testid="project-switcher-toggle"
										>
											<span className={`inline-block transition-transform ${showProjectDropdown ? "rotate-180" : ""}`}>
												<DropdownIcon className="w-3.5 h-3.5 block" />
											</span>
										</button>
									</Tooltip>
									{zoomOutSpaces.length > 0 && (
										<>
											<span className="w-px self-stretch bg-edge flex-shrink-0" aria-hidden="true" />
											<Tooltip content={t("spaces.zoomOut")}>
												<button
													onClick={() => (zoomOutSpaces.length === 1 ? zoomOutTo(zoomOutSpaces[0].id) : setShowSpacePicker((v) => !v))}
													aria-haspopup={zoomOutSpaces.length > 1 ? "menu" : undefined}
													aria-expanded={zoomOutSpaces.length > 1 ? showSpacePicker : undefined}
													aria-label={t("spaces.zoomOut")}
													data-testid="space-zoom-out"
													className="header-anim px-1.5 py-[3px] flex items-center justify-center text-fg-3 hover:text-fg hover:bg-elevated transition-colors"
												>
													<SpaceIcon className="w-3.5 h-3.5 block" />
												</button>
											</Tooltip>
										</>
									)}
								</div>
								{/* A project may sit in several spaces — the button never guesses
								    which one was meant, it asks. */}
								{showSpacePicker && zoomOutSpaces.length > 1 && (
									<div role="menu" className="absolute left-0 top-full mt-1.5 w-72 glass-float border border-edge rounded-xl shadow-2xl z-50 py-1">
										<div className="px-3 py-1 text-nano font-semibold uppercase tracking-wider text-fg-3">
											{t("spaces.zoomOutPick")}
										</div>
										{zoomOutSpaces.map((sp) => {
											// The board the user is already on is marked, not hidden: it
											// is the answer to "which one am I in", and removing it would
											// make the menu's length change with the route.
											const here = sp.id === routeSpace;
											return (
												<button
													key={sp.id}
													onClick={() => zoomOutTo(sp.id)}
													aria-current={here ? "true" : undefined}
													className={`w-full flex items-center gap-2 px-3 py-2 text-left transition-colors ${
														here ? "bg-accent/10 text-accent" : "text-fg-2 hover:bg-overlay-hover hover:text-fg"
													}`}
												>
													<SpaceIcon className={`w-3.5 h-3.5 flex-shrink-0 ${here ? "text-accent" : "text-fg-muted"}`} />
													<span className={`truncate ${isSpaceSensitive(sp, sensitiveProjectIds) ? MASK_CLASS : ""}`}>{sp.name}</span>
												</button>
											);
										})}
									</div>
								)}
								{/* `w-96`, not `w-72`: a row carries the space indent, an active-task
								    count and a shortcut badge beside the project name. */}
								{showProjectDropdown && (
									// `pb-1`, not `py-1`: the sticky search row below is flush with the
									// scrollport's top edge, and any top padding would leave a strip for
									// scrolled-away rows to show through above it.
									<div role="menu" className="absolute left-0 top-full mt-1.5 w-96 max-md:fixed max-md:inset-x-3 max-md:top-14 max-md:mt-0 max-md:w-auto glass-float border border-edge rounded-xl shadow-2xl z-50 pb-1 max-h-80 overflow-y-auto">
										{/* Search, pinned to the top of the scroller: past a dozen projects
										    the eye stopped finding the row, and the ⇧⌘K palette next to it is
										    how the same job is done without opening this menu at all. */}
										<div className="sticky top-0 z-10 mb-1 px-2 pt-2 pb-1.5 flex items-center gap-1.5 bg-overlay border-b border-edge">
											<div className="relative flex-1 min-w-0">
												<svg
													className="absolute left-2 top-1/2 -translate-y-1/2 w-3 h-3 text-fg-3 pointer-events-none"
													fill="none"
													viewBox="0 0 24 24"
													strokeWidth={1.5}
													stroke="currentColor"
													aria-hidden="true"
												>
													<path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
												</svg>
												{/* biome-ignore lint/a11y/noAutofocus: the menu is opened deliberately, and typing is why it was opened */}
												<input
													autoFocus
													type="text"
													value={projectQuery}
													onChange={(e) => {
														setProjectQuery(e.target.value);
														setSwitcherIndex(0);
														setSwitcherKeyNav(false);
														switcherRankFrozenRef.current = true;
													}}
													onKeyDown={handleSwitcherSearchKeyDown}
													placeholder={t("projectSwitch.placeholder")}
													aria-label={t("projectSwitch.placeholder")}
													data-testid="project-switcher-search"
													// `rounded`, not `rounded-md`: the menu's own corner is 12px and this
													// sits 8px inside it, so a concentric inner corner is 4px.
													className="w-full pl-6 pr-5 py-1 text-xs bg-base border border-edge rounded text-fg placeholder:text-fg-muted focus:border-edge-active transition-colors"
												/>
												{projectQuery && (
													<button
														type="button"
														onClick={() => {
															setProjectQuery("");
															setSwitcherIndex(0);
														}}
														aria-label={t("settings.searchClear")}
														className="absolute right-1.5 top-1/2 -translate-y-1/2 text-fg-3 hover:text-fg text-xs leading-none transition-[color,transform] duration-150 ease-out active:scale-[0.96]"
													>
														×
													</button>
												)}
											</div>
											{/* No tooltip: the chip carries its own label, and a hover card
											    repeating it verbatim is noise. `aria-label` stays for the narrow
											    variant, where only the combo is visible.
											    No `header-anim` either — that class only drives the `.hdr*` icon
											    loops and this chip has no such icon. */}
											{GO_TO_PROJECT_SHORTCUT && (
												<button
													type="button"
													onClick={openQuickSwitchPalette}
													data-testid="project-switcher-palette-hint"
													aria-label={t("projectSwitch.title")}
													// `transform`, not `scale`: Tailwind 3's `scale-*` compiles to the
													// `transform` property, so naming `scale` here would leave the press
													// snapping instead of easing.
													className="flex items-center gap-1 flex-shrink-0 px-1.5 py-1 rounded border border-edge bg-raised/60 text-fg-3 hover:text-fg hover:bg-elevated hover:border-edge-active transition-[color,background-color,border-color,transform] duration-150 ease-out active:scale-[0.96]"
												>
													<span className="text-nano font-medium max-md:hidden">{t("projectSwitch.title")}</span>
													{/* Dimmed by opacity, not by a fixed token: the combo then follows
													    the chip's own hover colour instead of staying dull beside it. */}
													<kbd className="text-dense font-mono opacity-70">
														{shortcutKeysForMode(GO_TO_PROJECT_SHORTCUT, isMac(), viewedOverRemote)}
													</kbd>
												</button>
											)}
										</div>
										{switcherRows.length === 0 && (
											<p className="px-3 py-3 text-center text-sm text-fg-muted">{t("projectSwitch.noResults")}</p>
										)}
										{switcherFilteredGroups === null ? (
											switcherRows.map((row) => renderSwitcherRow(row.project, "flat", switcherRowIndex.get(`flat:${row.project.id}`) ?? -1))
										) : (
											<>
												{/* The builtin Operations board never joins a space; it stays
												    pinned above every group, exactly as on the dashboard. */}
												{switcherBuiltins.map((p) => renderSwitcherRow(p, "builtin", switcherRowIndex.get(`builtin:${p.id}`) ?? -1))}
												{switcherFilteredGroups.map((group) => {
													const masked = group.space ? isSpaceSensitive(group.space, sensitiveProjectIds) : false;
													return (
														<div key={group.id} className="pt-2 first:pt-0">
															{/* Label, then a hairline running to the edge — the same
															    grammar the Keyboard settings use for their sections. A
															    space heading is a menu item of its own: it names a board,
															    so clicking it opens that board. Home names no space and
															    stays an inert label. The fold is a separate chevron, so
															    the heading keeps its one job. */}
															<div className="flex items-center">
															{renderSwitcherGroupChevron(group)}
															{group.space ? (
																<button
																	type="button"
																	role="menuitem"
																	onClick={() => openSpaceBoardFromSwitcher(group.space as Space)}
																	title={t("spaces.openBoard")}
																	className="group/space flex-1 min-w-0 pl-1 pr-3 pb-1 pt-0.5 flex items-center gap-2 text-left rounded-md hover:bg-overlay-hover"
																	data-testid={`switcher-space-${group.space.id}`}
																>
																	<SpaceIcon className="w-3.5 h-3.5 flex-shrink-0 text-accent/90" />
																	<span className={`text-nano font-semibold uppercase tracking-wider truncate text-accent/90 group-hover/space:text-accent ${masked ? MASK_CLASS : ""}`}>
																		{group.space.name}
																	</span>
																	<span className="text-nano text-fg-muted tabular-nums flex-shrink-0">{group.projects.length}</span>
																	<span aria-hidden="true" className="h-px flex-1 bg-accent/25" />
																	<span className="text-nano text-fg-muted opacity-0 transition-opacity group-hover/space:opacity-100 flex-shrink-0">
																		{t("spaces.openBoard")}
																	</span>
																	{switcherShortcutById[group.space.id] && (
																		<kbd className="flex-shrink-0 inline-flex items-center gap-0.5 text-dense text-fg-muted/60 font-mono">
																			{digitKeyLabel(switcherShortcutById[group.space.id])}
																		</kbd>
																	)}
																</button>
															) : (
																<div className="flex-1 min-w-0 pl-1 pr-3 pb-1 flex items-center gap-2">
																	<span className="text-nano font-semibold uppercase tracking-wider truncate text-fg-3">
																		{t("spaces.homeGroup")}
																	</span>
																	<span className="text-nano text-fg-muted tabular-nums flex-shrink-0">{group.projects.length}</span>
																	<span aria-hidden="true" className="h-px flex-1 bg-edge/60" />
																</div>
															)}
															</div>
															{/* The trunk: rows sit indented off a vertical rule, so a
															    project reads as filed under its space. */}
															{!group.collapsed && (
																<div id={`switcher-group-${group.id}`} className={`ml-3 border-l ${group.space ? "border-accent/30" : "border-edge/60"}`}>
																	{group.projects.map((p) => renderSwitcherRow(p, group.id, switcherRowIndex.get(`${group.id}:${p.id}`) ?? -1))}
																</div>
															)}
														</div>
													);
												})}
											</>
										)}
									</div>
								)}
							</div>
						) : seg.spaceLink ? (
							// Icon-only below `md`: the trail must not push the project chip
							// or back/forward off a phone. No tooltip on purpose — a hover
							// card would print a masked client's name straight onto camera.
							<button
								onClick={seg.onClick}
								data-testid="breadcrumb-space"
								aria-label={t("spaces.crumbOpenBoard", { name: seg.label })}
								className="header-anim flex items-center gap-1.5 min-w-0 flex-shrink max-md:min-h-[44px] max-md:px-1 text-fg-3 hover:text-fg transition-colors"
							>
								<SpaceIcon className="w-3.5 h-3.5 flex-shrink-0" />
								<span className={`truncate max-md:hidden ${seg.masked ? MASK_CLASS : ""}`}>{seg.label}</span>
							</button>
						) : seg.onClick ? (
							<button
								onClick={seg.onClick}
								className="text-fg-3 hover:text-fg transition-colors truncate"
							>
								{seg.label}
							</button>
						) : seg.task ? (
							// The badge owns variant switching, so it sits outside the hover
							// card: a control cannot share its trigger with a hover popover.
							<span className="flex items-center gap-1.5 min-w-0 overflow-hidden">
								<TaskBreadcrumbBadge
									task={seg.task}
									groupMembers={variantGroupFor(seg.task)}
									agents={agents}
									isFullPage={route.screen === "task"}
									navigate={navigate}
									onOpen={() => setShowProjectDropdown(false)}
								/>
								{/* Hovering the title is how the facts that no longer fit the
								    summary bar (labels, branch, seq, age) are reached. */}
								<TaskTitleHoverCard
									task={seg.task}
									project={projects.find((p) => p.id === seg.task?.projectId) ?? null}
									agents={agents}
								>
									<NativeBackendMark
										task={seg.task}
										className="w-3.5 h-3.5"
										testId="breadcrumb-native-backend"
									/>
									<InlineRename
										taskId={seg.task.id}
										projectId={seg.task.projectId}
										currentTitle={seg.label}
										hasCustomTitle={!!seg.task.customTitle}
									/>
								</TaskTitleHoverCard>
							</span>
						) : (
							<span className="flex items-baseline gap-1.5 min-w-0 overflow-hidden">
								{seg.badge && (
									<span className="font-mono text-micro text-accent/70 flex-shrink-0 tracking-wide">{seg.badge}</span>
								)}
								<span className="text-fg font-semibold truncate">{seg.label}</span>
							</span>
						)}
					</Fragment>
				))}
			</nav>

			{/* Actions — tmux sessions, changelog, project settings, global settings, external links */}
			<div className="flex items-center gap-0.5 flex-shrink-0" data-help-id="header.utilities">
				{/* Update download progress indicator */}
				{downloadStatus && downloadStatus !== "error" && !updateVersion && (
					<div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-accent/10 text-accent">
						<UpdateSpinner />
						<span className="text-micro font-semibold tabular-nums whitespace-nowrap">
							{downloadStatus === "checking" ? t("update.checking") : downloadLabel}
						</span>
					</div>
				)}
				{asksToCut && <RestartDialog tasks={tasks} projects={projects} onWhenDone={() => void handleRestart()} onNow={(ids) => void handleRestart(false, ids)} onClose={() => setAsksToCut(false)} />}
				{/* Update available indicator */}
				<QuitWaitChip isNarrow={isNarrow} spinner={<UpdateSpinner />} tasks={tasks} projects={projects} currentProjectId={currentProjectId} navigate={navigate} />
				{updateVersion && !quitWaits && (
					<div className="relative" ref={dropdownRef}>
						<Tooltip content={t("update.readyTooltip", { version: updateVersion })} detail={t("ttip.header.updateReady")}>
							<button
								onClick={() => setShowUpdateDropdown((v) => !v)}
								data-testid="update-chip"
								disabled={restartRuns}
								aria-busy={restartRuns || waitingForAgents !== null}
								className={`header-anim flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-accent/15 text-accent transition-colors ${restartRuns ? "cursor-default" : waitingForAgents !== null ? "hover:bg-accent/25" : "hover:bg-accent/25 motion-safe:animate-pulse"}`}
								aria-label={restartRuns ? busyLabel : waitingForAgents !== null ? waitingLabel : t("update.readyTooltip", { version: updateVersion })}
							>
								{restartRuns || waitingForAgents !== null ? <UpdateSpinner /> : <UpdateReadyIcon className="w-4 h-4" />}
								{chipText && <span className="text-micro font-semibold tabular-nums whitespace-nowrap">{chipText}</span>}
							</button>
					</Tooltip>
						{showUpdateDropdown && (
							<div className="absolute right-0 top-full mt-1.5 z-50">
								<UpdateReadyPopover
									version={updateVersion}
									changelog={updateChangelog}
									restarting={restartRuns}
									workingTasks={restartContext?.workingTasks ?? 0}
									interruptsTerminals={restartContext?.headless ?? false}
									agentsWorking={restartContext?.chats?.length ?? 0}
									waitingForAgents={waitingForAgents}
									waitingText={waitingLabel}
									waitingForDrafts={waitingForDrafts}
									canTakeOver={restartWait.automatic}
									blockers={
										<RestartBlockerList
											chats={waitsForCommands ? [] : waitingForAgents !== null ? restartWait.chats : restartContext?.chats ?? []}
											waiting={waitingForAgents !== null}
											draftsHeld={waitingForDrafts}
											tasks={tasks}
											projects={projects}
											currentProjectId={currentProjectId}
											navigate={navigate}
											onOpen={() => setShowUpdateDropdown(false)}
										/>
									}
									onDiscardDrafts={() => void askToDiscardDrafts(waitingForDrafts)}
									onCancelRestart={cancelRestart}
									keepsRemoteLink={restartContext?.headless ?? false}
									commands={waitsForCommands && heldBy && <CutCommands work={heldBy} tasks={tasks} projects={projects} dense />}
									onCutCommands={waitsForCommands && !restartWait.automatic && heldBy ? () => void handleRestart(false, heldBy.commands.map(({ id }) => id)) : undefined}
									onRestart={() => void askToRestart()}
									onSeeAllChanges={() => {
										setShowUpdateDropdown(false);
										navigate({ screen: "changelog" });
									}}
								/>
							</div>
						)}
					</div>
				)}

				{/* The tmux session list lives in the overflow menu at every width —
				    a diagnostic panel nobody opens on the happy path. */}

				{/* Overflow menu — low-frequency actions (Stats / GitHub / Report / Changelog)
				    always live under a single kebab to keep the header lean. It opens the
				    cluster (leftmost) because it is the one control present on every screen,
				    so nothing shifts under the cursor; the settings pair keeps the right end.
				    On narrow the whole cluster folds into the action sheet below instead. */}
				{!isNarrow && (
					<div className="relative" ref={overflowMenuRef}>
						<Tooltip content={t("header.moreActions")} detail={t("ttip.header.moreActions")}>
							{/* Horizontal dots inside a visible chip: the old vertical kebab, borderless
							    and next to real `|` separators, read as one more separator instead of a
							    control. The border is what says "button", the row of dots says "menu". */}
							<button
								onClick={() => setShowOverflowMenu((v) => !v)}
								className={`header-anim flex items-center transition-colors px-1.5 py-1 rounded-lg border ${
									showOverflowMenu
										? "text-fg bg-elevated border-edge-active"
										: "text-fg-2 border-edge bg-raised/60 hover:text-fg hover:bg-elevated hover:border-edge-active"
								}`}
								aria-label={t("header.moreActions")}
								aria-haspopup="menu"
								aria-expanded={showOverflowMenu}
							>
								<OverflowDotsIcon className="w-[1.125rem] h-[1.125rem]" />
							</button>
					</Tooltip>
						{showOverflowMenu && (
							<div className="absolute right-0 top-full mt-1.5 w-52 glass-float border border-edge rounded-xl shadow-2xl z-50 py-1" role="menu">
								{/* Stateful rows: they keep the menu open on click, because the row
								    itself (icon state, session count, memory number) is the answer. */}
								<PreventSleepToggle variant="row" />
								<MemoryHeadroomIndicator navigate={navigate} variant="menu" />
								<SystemLoadRows navigate={navigate} />
								<AgentTrafficIndicator
									projectId={currentProjectId}
									onOpenLog={() => {
										setShowOverflowMenu(false);
										window.dispatchEvent(new CustomEvent(OPEN_AGENT_TRAFFIC_LOG_EVENT));
									}}
									variant="menu"
								/>
								{viewedOverRemote && <ConnectionQualityIndicator variant="menu" />}
								{viewedOverRemote && meshAvailable && (
									<button
										role="menuitem"
										onClick={() => {
											setShowOverflowMenu(false);
											void openRemoteAccess({ tab: "mesh" });
										}}
										className="header-anim w-full text-left px-3 py-2 flex items-center gap-2.5 text-fg-2 hover:bg-overlay-hover hover:text-fg transition-colors"
									>
										<RemoteQRIcon className="w-[1.125rem] h-[1.125rem] flex-shrink-0" />
										<span className="text-sm">{t("mesh.tab")}</span>
									</button>
								)}
								<TmuxSessionManager navigate={navigate} variant="menu" />
								<button
									role="menuitem"
									onClick={() => {
										setShowOverflowMenu(false);
										window.dispatchEvent(new CustomEvent("menu:open-quick-shell"));
									}}
									className="header-anim w-full text-left px-3 py-2 flex items-center gap-2.5 text-fg-2 hover:bg-overlay-hover hover:text-fg transition-colors"
									aria-label={t("quickShell.tooltipWithShortcut")}
								>
									<QuickShellIcon className="w-[1.125rem] h-[1.125rem] flex-shrink-0" />
									<span className="text-sm">{t("quickShell.open")}</span>
								</button>
								<div className="my-1 border-t border-edge" />
								{!statsNavHidden && route.screen !== "stats" && (
									<button
										role="menuitem"
										onClick={() => {
											setShowOverflowMenu(false);
											navigate({ screen: "stats" });
										}}
										className="header-anim w-full text-left px-3 py-2 flex items-center gap-2.5 text-fg-2 hover:bg-overlay-hover hover:text-fg transition-colors"
									>
										<StatsIcon className="w-[1.125rem] h-[1.125rem] flex-shrink-0" />
										<span className="text-sm">{t("header.statsLabel")}</span>
									</button>
								)}
								{route.screen !== "sessions" && (
									<button
										role="menuitem"
										onClick={() => {
											setShowOverflowMenu(false);
											openSessions();
										}}
										className="header-anim w-full text-left px-3 py-2 flex items-center gap-2.5 text-fg-2 hover:bg-overlay-hover hover:text-fg transition-colors"
									>
										<SessionsIcon className="w-[1.125rem] h-[1.125rem] flex-shrink-0" />
										<span className="text-sm">{t("sessions.title")}</span>
									</button>
								)}
								{route.screen !== "library" && (
									<button
										role="menuitem"
										onClick={() => {
											setShowOverflowMenu(false);
											openLibrary();
										}}
										className="header-anim w-full text-left px-3 py-2 flex items-center gap-2.5 text-fg-2 hover:bg-overlay-hover hover:text-fg transition-colors"
									>
										<LibraryIcon className="w-[1.125rem] h-[1.125rem] flex-shrink-0" />
										<span className="text-sm">{t("library.title")}</span>
									</button>
								)}
								<button
									role="menuitem"
									onClick={() => {
										setShowOverflowMenu(false);
										window.open("https://h0x91b.github.io/dev-3.0/", "_blank");
									}}
									className="header-anim w-full text-left px-3 py-2 flex items-center gap-2.5 text-fg-2 hover:bg-overlay-hover hover:text-fg transition-colors"
								>
									<GitHubIcon className="w-[1.125rem] h-[1.125rem] flex-shrink-0" />
									<span className="text-sm">{t("header.githubLabel")}</span>
								</button>
								<button
									role="menuitem"
									onClick={() => {
										setShowOverflowMenu(false);
										window.open("https://github.com/h0x91b/dev-3.0/issues", "_blank");
									}}
									className="header-anim w-full text-left px-3 py-2 flex items-center gap-2.5 text-fg-2 hover:bg-overlay-hover hover:text-fg transition-colors"
								>
									<ReportBugIcon className="w-[1.125rem] h-[1.125rem] flex-shrink-0" />
									<span className="text-sm">{t("header.reportLabel")}</span>
								</button>
								{route.screen !== "changelog" && (
									<button
										role="menuitem"
										onClick={() => {
											setShowOverflowMenu(false);
											navigate({ screen: "changelog" });
										}}
										className="header-anim w-full text-left px-3 py-2 flex items-center gap-2.5 text-fg-2 hover:bg-overlay-hover hover:text-fg transition-colors"
									>
										<ChangelogIcon className="w-[1.125rem] h-[1.125rem] flex-shrink-0" />
										<span className="text-sm">{t("header.changelogLabel")}</span>
									</button>
								)}
								{hiddenHeaderIds.length > 0 && (
									<>
										<div className="my-1 border-t border-edge" />
										{hiddenHeaderIds.map((id) => {
											const rows: Partial<Record<HideableControlId, { Icon: typeof AgentTrafficIcon; label: string }>> = {
												"agent-traffic": { Icon: AgentTrafficIcon, label: t("traffic.label") },
												"project-terminal-button": { Icon: ProjectTerminalIcon, label: t("projectTerminal.open") },
												"remote-access-qr": { Icon: RemoteQRIcon, label: t("header.remoteAccessLabel") },
											};
											const row = rows[id];
											if (!row) return null;
											return (
												<button
													key={id}
													role="menuitem"
													onClick={() => restoreControl(id)}
													className="header-anim w-full text-left px-3 py-2 flex items-center gap-2.5 text-fg-2 hover:bg-overlay-hover hover:text-fg transition-colors"
												>
													<row.Icon className="w-[1.125rem] h-[1.125rem] flex-shrink-0" />
													<span className="text-sm flex-1">{row.label}</span>
													<svg className="w-3.5 h-3.5 text-fg-muted flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
														<path d="M3 12a9 9 0 1 0 3-6.7" />
														<path d="M3 4v5h5" />
													</svg>
												</button>
											);
										})}
									</>
								)}
							</div>
						)}
					</div>
				)}

				{/* Agent traffic — a conditional slot immediately right of the three dots:
				    the pill is here for as long as the project's agents have messaged each
				    other, and absent entirely for a project where they never have. The
				    badge on it is the unread count, which is a different question. Never on
				    a phone header (bible §5.9, §12.6). */}
				<HideableControl id="agent-traffic">
					<AgentTrafficIndicator
						projectId={currentProjectId}
						onOpenLog={() => window.dispatchEvent(new CustomEvent(OPEN_AGENT_TRAFFIC_LOG_EVENT))}
					/>
				</HideableControl>

				{/* A server that lost folder access breaks every terminal, so this warning never
				    folds into the kebab: the phone is where the old launch toast went unseen. */}
				<TmuxServerPill narrow={isNarrow} />

				{/* Prevent-sleep lives in the kebab sheet only, at every width: it is on for
				    everyone and practically never switched off, so a permanent header slot
				    bought nothing. */}

				{/* Memory headroom — the one ambient resource readout in the header
				    (PRODUCT_UX_BIBLE §12.6). The bar carries it only while the OS
				    reports pressure; with headroom to spare it lives in the overflow
				    menu instead (the component decides — see its `variant`). Folds into
				    the kebab sheet on narrow, where the breakdown is a BottomSheet. */}
				{!isNarrow && <MemoryHeadroomIndicator navigate={navigate} />}
				{/* CPU and disk earn a pill only at warn/critical (Settings → System levels). */}
				{!isNarrow && <SystemLoadRows navigate={navigate} variant="bar" />}

				{/* Ambient agent rate-limit indicator — hidden until any limit data exists
				    (folded into the kebab bottom sheet on narrow). */}
				{!isNarrow && <RateLimitIndicator compact={compact} projectId={currentProjectId} task={openTask} onOpenSessions={openSessions} />}

				{/* Quick Shell lives in the overflow menu at every width — it is a
				    keyboard action (⌘⇧`) far more than a button. */}

				{/* Project Terminal — visible when inside a git project. Hidden for
				    virtual ("Operations") boards: their synthetic path is created
				    lazily per-task, so opening one throws "Project path does not
				    exist" (same reason Git Pull below is hidden). */}
				{"projectId" in route && !isVirtualProject && !isNarrow && !projectTerminalHidden && (
					<HideableControl id="project-terminal-button">
						<Tooltip content={t("projectTerminal.tooltipWithShortcut")} detail={showRepoRunningDot ? `${t("projectTerminal.running")}. ${t("ttip.header.projectTerminal")}` : t("ttip.header.projectTerminal")}>
							<button
								onClick={() => {
									if (route.screen === "project-terminal") {
										navigate({ screen: "project", projectId: route.projectId });
									} else {
										navigate({ screen: "project-terminal", projectId: route.projectId });
									}
								}}
								className={`header-anim flex items-center gap-1 transition-colors px-1.5 py-1 rounded-lg ${
									route.screen === "project-terminal"
										? "text-accent bg-accent/15 hover:bg-accent/25"
										: "text-fg-3 hover:text-fg hover:bg-elevated"
								}`}
								aria-label={showRepoRunningDot ? `${t("projectTerminal.tooltipWithShortcut")}. ${t("projectTerminal.running")}` : t("projectTerminal.tooltipWithShortcut")}
								data-repo-running={showRepoRunningDot || undefined}
							>
								<span className="relative inline-flex">
									<ProjectTerminalIcon className="w-[1.125rem] h-[1.125rem]" />
									{showRepoRunningDot && (
										<span data-testid="repo-running-dot" aria-hidden className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-accent" />
									)}
								</span>
								{!compact && <span className="text-micro font-medium">{t("projectTerminal.open")}</span>}
							</button>
						</Tooltip>
					</HideableControl>
				)}

				{/* Git Pull — quick pull of origin/{main|master} into project main worktree.
				    Hidden for virtual ("Operations") boards, which have no git repo.
				    Folded into the kebab bottom sheet on narrow. */}
				{"projectId" in route && showGitPull && !isNarrow && (
					<GitPullButton projectId={route.projectId} compact={compact} />
				)}

				{/* Remote Access QR Code (folded into the kebab on narrow). Seen from the
				    far end of a remote session the QR offers a code for the connection you
				    are already using, so that slot carries the connection-quality readout
				    instead — a swap, never a second control. */}
				{!isNarrow && !viewedOverRemote && !remoteAccessQrHidden && (
					<HideableControl id="remote-access-qr">
						<Tooltip content={t("header.remoteAccessTooltip")} detail={t("ttip.header.remoteAccess")}>
							<button
								onClick={() => { void openRemoteAccess(); }}
								className={`header-anim flex items-center gap-1 transition-colors px-1.5 py-1 rounded-lg ${remoteAccessActive ? "text-accent bg-accent/15 hover:bg-accent/25 remote-access-active" : "text-fg-3 hover:text-fg hover:bg-elevated"}`}
								aria-label={t("header.remoteAccessTooltip")}
							>
								<RemoteQRIcon className="w-[1.125rem] h-[1.125rem]" />
							</button>
						</Tooltip>
					</HideableControl>
				)}
				{/* …and it takes that slot only while the connection misbehaves. A healthy
				    remote session shows nothing here; the number stays in the kebab. */}
				{!isNarrow && viewedOverRemote && <ConnectionQualityIndicator />}

				{/* Help mode ("Explain this screen") — bright accent "?", always inline on
				    every screen (never folds into the kebab); narrow gets it via the sheet. */}
				{!isNarrow && (
					<div className="relative">
					<Tooltip
						content={t("header.helpTooltip")}
						detail={t("ttip.header.helpMode")}
						kbd={HELP_MODE_SHORTCUT ? shortcutKeysFor(HELP_MODE_SHORTCUT) : undefined}
						// The callout below says the same thing, in the same place — hovering
						// would stack two copies of one sentence on top of each other.
						disabled={highlightHelp || suppressHelpCallout}
					>
						<button
							onClick={() => window.dispatchEvent(new CustomEvent("menu:enter-help-mode"))}
							className={`header-anim flex items-center text-accent hover:text-accent-emphasis transition-colors px-1.5 py-1 rounded-lg hover:bg-accent/10${
								highlightHelp ? " bg-accent/10 ring-1 ring-accent/40 motion-safe:animate-help-attractor" : ""
							}`}
							aria-label={t("header.helpTooltip")}
							data-help-attractor={highlightHelp ? "on" : undefined}
							data-testid="header-help-mode"
						>
							<HelpModeIcon className="w-[1.125rem] h-[1.125rem]" />
						</button>
					</Tooltip>
					{/* The attention lives beside the control, never as a plate in the middle
					    of a screen (bible §5.4a). Dismissing it counts as discovery, so it
					    never returns. Anchored, not portalled: it must move with the button. */}
					{highlightHelp && (
						<div
							role="note"
							data-testid="help-attractor-callout"
							className="absolute right-0 top-full mt-2 z-50 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-accent/40 glass-float shadow-popover px-3.5 py-3 text-left"
						>
							<button
								type="button"
								onClick={() => window.dispatchEvent(new CustomEvent(HELP_ATTRACTOR_DISMISS_EVENT))}
								aria-label={t("header.helpCallout.dismiss")}
								data-testid="help-attractor-dismiss"
								className="absolute top-1.5 right-1.5 text-fg-muted hover:text-fg transition-colors px-1.5 py-0.5 rounded-md hover:bg-elevated-hover text-sm leading-none"
							>
								×
							</button>
							<div className="text-fg text-sm font-semibold pr-6">{t("header.helpCallout.title")}</div>
							<p className="text-fg-3 text-xs leading-relaxed mt-1">{t("header.helpCallout.body")}</p>
						</div>
					)}
					</div>
				)}

				{/* Project settings — anywhere inside a project (not on project-settings screen itself) */}
				{"projectId" in route && route.screen !== "project-settings" && !isNarrow && (
					<Tooltip content={t("header.projectSettings")} detail={t("ttip.header.projectSettings")}>
					<button
						onClick={() =>
							navigate({
								screen: "project-settings",
								projectId: route.projectId,
							})
						}
						className="header-anim flex items-center gap-1 text-fg-3 hover:text-fg transition-colors px-1.5 py-1 rounded-lg hover:bg-elevated"
						aria-label={t("header.projectSettings")}
					>
						<WrenchIcon className="w-[1.125rem] h-[1.125rem]" />
						{!compact && <span className="text-micro font-medium">{t("header.projLabel")}</span>}
					</button>
					</Tooltip>
				)}

				{/* Global settings (folded into the kebab on narrow) */}
				{route.screen !== "settings" && !isNarrow && (
					<Tooltip content={t("header.globalSettingsTooltip")} detail={t("ttip.header.globalSettings")}>
					<button
						onClick={() => navigate({ screen: "settings" })}
						className="header-anim flex items-center gap-1 text-fg-3 hover:text-fg transition-colors px-1.5 py-1 rounded-lg hover:bg-elevated"
						aria-label={t("header.globalSettingsTooltip")}
					>
						<SlidersIcon className="w-[1.125rem] h-[1.125rem]" />
						{!compact && <span className="text-micro font-medium">{t("header.globalLabel")}</span>}
					</button>
					</Tooltip>
				)}

				{/* Narrow viewport: one kebab folds the simple cluster actions into a bottom sheet. */}
				{isNarrow && (
					<Tooltip content={t("header.moreActions")} detail={t("ttip.header.moreActions")}>
						<button
							onClick={() => setShowActionSheet(true)}
							className="header-anim flex items-center justify-center w-9 h-9 rounded-lg border border-edge bg-raised/60 text-fg-2 hover:text-fg hover:bg-elevated hover:border-edge-active transition-colors"
							aria-label={t("header.moreActions")}
							aria-haspopup="dialog"
						>
							<OverflowDotsIcon className="w-[1.125rem] h-[1.125rem]" />
						</button>
				</Tooltip>
				)}
			</div>
		</div>
		{isNarrow && (
			<BottomSheet
				open={showActionSheet}
				onClose={() => setShowActionSheet(false)}
				title={t("header.moreActions")}
				testId="header-action-sheet"
			>
				<div className="flex flex-col">
					{/* Stateful widgets folded off the header on narrow: prevent-sleep,
					    memory headroom, rate-limit, git-pull, tmux sessions. Reused verbatim
					    so their live state / popovers / modals keep working (those overlays
					    layer above the sheet — see the z-index in TmuxSessionManager /
					    GitPullErrorModal). */}
					<div className="flex flex-wrap items-center gap-1.5 pb-3 mb-1 border-b border-edge/60">
						<PreventSleepToggle />
						<MemoryHeadroomIndicator navigate={navigate} />
						{viewedOverRemote && <ConnectionQualityIndicator />}
						<RateLimitIndicator
							compact={false}
							projectId={currentProjectId}
							task={openTask}
							onOpenSessions={() => {
								setShowActionSheet(false);
								openSessions();
							}}
						/>
						{currentProjectId && showGitPull && (
							<GitPullButton projectId={currentProjectId} compact={false} />
						)}
						<TmuxSessionManager navigate={navigate} />
					</div>
					<SystemLoadRows navigate={navigate} />
					{/* Agent traffic is the phone's only way in, so it is a row here — and it
					    takes the same shape as the rows below it, not the chip row above. */}
					<AgentTrafficIndicator
						projectId={currentProjectId}
						onOpenLog={() => {
							setShowActionSheet(false);
							window.dispatchEvent(new CustomEvent(OPEN_AGENT_TRAFFIC_LOG_EVENT));
						}}
						variant="sheet"
					/>
					{headerSheetRows.map((row) => (
						<button
							key={row.key}
							type="button"
							onClick={() => {
								setShowActionSheet(false);
								row.run();
							}}
							className="w-full text-left px-2 py-3 rounded-lg text-fg-2 hover:bg-overlay-hover hover:text-fg transition-colors text-sm"
						>
							{row.label}
						</button>
					))}
				</div>
			</BottomSheet>
		)}
		{/* The update prompt is not a toast: it never expires, it is never evicted, and
		    it carries a restart deadline. So it does NOT own a corner of its own — it
		    pins into the toast host's slot, above the transient pile, and the two can no
		    longer cover each other. Width matches a toast card so the column has one
		    trailing edge. */}
		{showToast && updateVersion && pinnedToastSlot && createPortal(
			<div className="animate-slide-in-right pointer-events-auto" data-testid="update-prompt-pinned">
				<div className="glass-float border border-accent/30 rounded-xl shadow-2xl p-4 w-[26rem] max-w-[calc(100vw-2rem)] flex items-start gap-3">
					<UpdateReadyIcon className="w-5 h-5 text-accent mt-0.5 flex-shrink-0" />
					<div className="flex-1 min-w-0">
						<div className="text-fg text-sm font-semibold">
							{t("update.readyTitle", { version: offeredBuild.core })}
							{offeredBuild.channel === "canary" && offeredBuild.sha && (
								<>
									{" "}
									<CanaryBadge sha={offeredBuild.sha} fullVersion={updateVersion} />
								</>
							)}
						</div>
						<div className="text-fg-3 text-xs mt-1">
							{t("update.sessionsNote")}
						</div>
						<UpdateWhatsNew
							version={updateVersion}
							changelog={updateChangelog}
							className="mt-2.5"
							onSeeAllChanges={() => {
								dismissToast();
								navigate({ screen: "changelog" });
							}}
						/>
						{remoteEngaged && (
							<div className="text-fg-3 text-xs mt-2" data-testid="update-remote-no-countdown">
								{t("update.remoteNoAutoRestart")}
							</div>
						)}
						{(restartContext?.chats?.length ?? 0) > 0 && (
							<div className="text-fg-3 text-xs mt-2" data-testid="update-agents-wait-note">
								{t.plural("update.agentsWorkingNote", restartContext?.chats?.length ?? 0)}
							</div>
						)}
						<div className="flex items-center gap-2 mt-2.5">
							<button
								onClick={() => void askToRestart()}
								className="px-3 py-1.5 text-xs font-medium rounded-lg bg-accent-fill text-white hover:bg-accent-fill-hover transition-colors"
							>
								{countdown !== null && countdown > 0 ? t("update.restartCountdown", { seconds: String(countdown) }) : t("update.restartBtn")}
							</button>
							<button
								onClick={dismissToast}
								className="px-3 py-1.5 text-xs font-medium rounded-lg text-fg-3 hover:text-fg hover:bg-overlay-hover transition-colors"
							>
								{t("update.postponeBtn")}
							</button>
						</div>
					</div>
					<button
						onClick={dismissToast}
						aria-label={t("update.postponeBtn")}
						data-testid="update-prompt-close"
						className="text-fg-muted hover:text-fg transition-colors flex-shrink-0"
					>
						<svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
							<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
						</svg>
					</button>
				</div>
			</div>,
			pinnedToastSlot,
		)}
		</>
	);
}

export default GlobalHeader;
