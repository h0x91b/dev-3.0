import { useEffect, useRef, useState } from "react";
import { api, isElectrobun } from "../rpc";
import { useT } from "../i18n";
import HelpSpot from "./HelpSpot";
import TerminalView from "../TerminalView";
import type { TerminalHandle } from "../TerminalView";
import ExtraKeyBar from "./ExtraKeyBar";
import ScrollToLatestButton from "./ScrollToLatestButton";
import TerminalComposer, { type TerminalComposerApi } from "./TerminalComposer";
import { isTouchPrimary } from "../utils/platform";
import { BackIcon } from "./HeaderIcons";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { subscribeTerminalPaste, terminalPasteTarget } from "../terminal-paste-request";
import { TerminalCompanion } from "../terminal-companion/TerminalCompanion";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";
import { toastClearanceRef } from "../toast-clearance";
import { confirm } from "../confirm";
import { toast } from "../toast";
import Tooltip from "./Tooltip";

/** A shell this view started that exits this soon failed to start: show the error, do not leave. */
export const PROJECT_SHELL_EARLY_EXIT_MS = 5000;

interface ProjectTerminalProps {
	projectId: string;
	projectPath: string;
	projectName: string;
	onBack: () => void;
	/** Leaves after the session ended (End session or the shells exited), replacing this screen in history. */
	onSessionGone?: () => void;
	onEditFolders?: () => void;
}

/** The project's "Repo" screen: a shell in the main checkout with its file explorer beside it. */
function ProjectTerminal({ projectId, projectPath, projectName, onBack, onSessionGone, onEditFolders }: ProjectTerminalProps) {
	const t = useT();
	const isNarrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	const [ptyUrl, setPtyUrl] = useState<string | null>(null);
	// Why the terminal could not open; null while it is fine. Raw error text may hold paths, so it is masked.
	const [error, setError] = useState<{ text: string; raw: boolean } | null>(null);
	const [restarting, setRestarting] = useState(false);
	// Same touch input model as TaskTerminal: compose mode by default, ⌨ raw toggle.
	const touchInput = !isElectrobun && isTouchPrimary();
	const [scrolledUp, setScrolledUp] = useState(false);
	// Undefined off touch: its absence keeps the copy-mode poll from arming on a pointer.
	const scrollSignal = touchInput ? setScrolledUp : undefined;
	const [termHandle, setTermHandle] = useState<TerminalHandle | null>(null);
	const [rawMode, setRawMode] = useState(false);
	const composerApiRef = useRef<TerminalComposerApi | null>(null);

	function toggleRawMode() {
		setRawMode((prev) => {
			const next = !prev;
			if (next) termHandle?.focus();
			else termHandle?.blur();
			return next;
		});
	}

	// ExtraKeyBar attach → compose mode drops paths into the composer draft;
	// raw mode pastes them straight onto the prompt.
	function handleAttachPaths(paths: string[]) {
		const escaped = paths.map((p) => p.replace(/ /g, "\\ "));
		if (!rawMode && composerApiRef.current) composerApiRef.current.appendPaths(escaped);
		else termHandle?.paste(`${escaped.join(" ")} `);
	}

	// A session key, not a task id: no task record backs it.
	const sessionKey = terminalPasteTarget(projectId);

	// The explorer's "insert path": compose mode drafts it, otherwise it lands on the prompt.
	useEffect(() => {
		return subscribeTerminalPaste(sessionKey, (text) => {
			if (touchInput && !rawMode && composerApiRef.current) {
				composerApiRef.current.appendPaths([text.trim()]);
				return;
			}
			termHandle?.paste(text);
			termHandle?.focus();
		});
	}, [sessionKey, touchInput, rawMode, termHandle]);

	useEffect(() => {
		let cancelled = false;
		startedAtRef.current = "pending";
		(async () => {
			try {
				const { url, created } = await api.request.getProjectPtyUrl({ projectId });
				if (cancelled || !armStart(created)) return;
				setPtyUrl(url);
			} catch (err) {
				if (cancelled) return;
				console.error("[ProjectTerminal] getProjectPtyUrl FAILED:", err);
				setError({ text: errorText(err), raw: true });
			}
		})();
		return () => { cancelled = true; };
	}, [projectId]);

	// Leaving is one-shot: End session's own kill also fires projectPtyDied.
	const onGoneRef = useRef(onSessionGone ?? onBack);
	onGoneRef.current = onSessionGone ?? onBack;
	const leftRef = useRef(false);
	const endingRef = useRef(false);
	// "pending" until getProjectPtyUrl answers; a time only if this view started the shell; null once late.
	const startedAtRef = useRef<number | "pending" | null>("pending");
	/** False when the shell already died while the request was pending: the error screen stays. */
	function armStart(created: boolean): boolean {
		if (startedAtRef.current !== "pending") return false;
		startedAtRef.current = created ? Date.now() : null;
		return true;
	}
	function leave() {
		if (leftRef.current) return;
		leftRef.current = true;
		onGoneRef.current();
	}

	useEffect(() => {
		leftRef.current = false;
		function onProjectPtyDied(e: Event) {
			const detail = (e as CustomEvent).detail;
			if (detail?.projectId !== projectId || endingRef.current || leftRef.current) return;
			const startedAt = startedAtRef.current;
			// A shell this view started that dies at once failed (bad rc file, bad $SHELL): keep the error screen.
			if (startedAt === "pending" || (startedAt !== null && Date.now() - startedAt < PROJECT_SHELL_EARLY_EXIT_MS)) {
				console.warn("[ProjectTerminal] Repo shell exited right after it started", { projectId: projectId.slice(0, 8) });
				startedAtRef.current = null;
				setPtyUrl(null);
				setError({ text: t("projectTerminal.exitedAtStart"), raw: false });
				return;
			}
			toast.info(t("projectTerminal.shellExited"), { background: true, source: "terminal" });
			leave();
		}
		window.addEventListener("rpc:projectPtyDied", onProjectPtyDied);
		return () => {
			leftRef.current = true;
			window.removeEventListener("rpc:projectPtyDied", onProjectPtyDied);
		};
	}, [projectId, t]);

	/** A restarted app has forgotten the session; ask for it again so the open view reconnects. */
	async function reregisterSession(): Promise<boolean> {
		await api.request.getProjectPtyUrl({ projectId });
		return true;
	}

	const [ending, setEnding] = useState(false);

	/** Back to Board keeps the shell alive; this ends it, asking first if a pane runs more than a shell. */
	async function handleEndSession() {
		setEnding(true);
		try {
			const state = await api.request.getProjectTerminalState({ projectId });
			if (state.running && state.busyCommands?.length !== 0) {
				const message = state.busyCommands
					? t("projectTerminal.endConfirmMessage", { commands: state.busyCommands.join(", ") })
					: t("projectTerminal.endConfirmUnknown");
				const confirmed = await confirm({
					title: t("projectTerminal.endConfirmTitle"),
					message,
					confirmLabel: t("projectTerminal.endSession"),
					danger: true,
					focusCancel: true,
				});
				if (!confirmed) return;
			}
			endingRef.current = true;
			await api.request.destroyProjectTerminal({ projectId });
			leave();
		} catch (err) {
			console.warn("[ProjectTerminal] End session failed", { projectId: projectId.slice(0, 8), err });
			toast.error(t("projectTerminal.endFailed", { error: err instanceof Error ? err.message : String(err) }), { source: "terminal" });
		} finally {
			endingRef.current = false;
			setEnding(false);
		}
	}

	async function handleRestart() {
		setRestarting(true);
		try {
			// Destroy old session first, then get a fresh one
			await api.request.destroyProjectTerminal({ projectId }).catch(() => {});
			startedAtRef.current = "pending";
			const { url, created } = await api.request.getProjectPtyUrl({ projectId });
			if (!armStart(created)) return;
			setPtyUrl(url);
			setError(null);
		} catch (err) {
			console.error("[ProjectTerminal] Restart failed:", err);
			setError({ text: errorText(err), raw: true });
		} finally {
			setRestarting(false);
		}
	}

	if (error !== null) {
		return (
			<div className="flex items-center justify-center h-full">
				<div className="bg-raised border border-edge rounded-lg p-6 max-w-md w-full space-y-4">
					<div className="flex items-center gap-2 font-medium text-fg">
						<span className="text-lg">{"\u23F9"}</span>
						<span>{t("projectTerminal.openFailed")}</span>
					</div>
					{error.text && <p className={`text-fg-3 text-sm break-words ${error.raw ? "streamer-private" : ""}`}>{error.text}</p>}
					<div className="flex gap-3 pt-2">
						<button
							onClick={handleRestart}
							disabled={restarting}
							className="flex-1 px-4 py-2 bg-accent-fill text-white rounded text-sm font-medium hover:bg-accent-fill-hover transition-colors disabled:opacity-50"
						>
							{restarting ? t("terminal.connecting") : t("projectTerminal.tryAgain")}
						</button>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="relative h-full w-full flex flex-col overflow-hidden">
			{/* Back to board toolbar */}
			<div ref={toastClearanceRef} className="flex items-center justify-between px-4 py-1.5 border-b border-edge flex-shrink-0 bg-glass-panel" data-collapse-on-compose>
				<button
					onClick={onBack}
					className="header-anim flex items-center gap-1.5 text-fg-3 hover:text-fg transition-colors text-sm"
				>
					<BackIcon className="w-3.5 h-3.5" />
					<span>{t("projectTerminal.backToBoard")}</span>
				</button>
				<div className="flex items-center gap-3">
					<span className="text-fg-muted text-xs truncate max-w-[20rem] streamer-private">{projectPath}</span>
					<kbd className="text-dense text-fg-muted/60 font-mono px-1.5 py-0.5 rounded bg-elevated border border-edge">
						{t("projectTerminal.shortcutHint")}
					</kbd>
					<Tooltip content={t("projectTerminal.endSessionTooltip")}>
						<button
							type="button"
							onClick={handleEndSession}
							disabled={ending || !ptyUrl}
							className="header-anim px-2 py-0.5 rounded text-xs text-fg-3 hover:text-danger hover:bg-elevated transition-colors disabled:opacity-50"
						>
							{t("projectTerminal.endSession")}
						</button>
					</Tooltip>
					<HelpSpot topicId="terminal.quick-shell" />
				</div>
			</div>
			<div className="relative flex-1 min-h-0 overflow-hidden">
				<TerminalCompanion projectId={projectId} rootLabel={projectName} enabled={!isNarrow} openOnEnter onEditFolders={onEditFolders}>
				{ptyUrl ? (
					<TerminalView
						ptyUrl={ptyUrl}
						taskId={sessionKey}
						projectId={projectId}
						onReady={setTermHandle}
						onSessionUnknown={reregisterSession}
						touchComposeMode={touchInput && !rawMode}
						onScrolledIntoHistory={scrollSignal}
					/>
				) : (
					<div className="flex items-center justify-center h-full">
						<div className="flex items-center gap-3">
							<div className="w-2 h-2 rounded-full bg-accent animate-pulse" />
							<span className="text-fg-3 text-sm">{t("terminal.connecting")}</span>
						</div>
					</div>
				)}
				{scrolledUp && termHandle && (
					<ScrollToLatestButton onClick={() => termHandle.scrollToBottom()} />
				)}
				</TerminalCompanion>
			</div>
			{/* Keep the composer mounted in raw mode (hidden) so a draft survives the toggle. */}
			{touchInput && termHandle && (
				<div className={rawMode ? "hidden" : "contents"}>
					<TerminalComposer handle={termHandle} projectId={projectId} apiRef={composerApiRef} />
				</div>
			)}
			{touchInput && termHandle && (
				<ExtraKeyBar
					handle={termHandle}
					rawMode={rawMode}
					onToggleRaw={toggleRawMode}
					attachProjectId={projectId}
					onAttachPaths={handleAttachPaths}
				/>
			)}
		</div>
	);
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

export default ProjectTerminal;
