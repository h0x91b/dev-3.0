import { useState, useEffect, useRef } from "react";
import type { HarnessThinkingLevel } from "../../shared/harness-conversation";
import { clearTaskTerminalEnded, focusHarnessChat } from "../harness/chat-selection";
import { requestComposerEntry } from "../harness/composer-entry-focus";
import { harnessConversationKey } from "../../shared/harness-chats";
import { DEV3_AGENT_ID, isDev3Variant, withoutDev3Agent } from "../../shared/dev3-agent";
import { dev3Start, dev3SwitchStart } from "../../shared/coordinator-launch";
import type { AgentCheckResult, CodingAgent, GlobalSettings, Project, Task } from "../../shared/types";
import type { HandoffPreview, HandoffSourceOption, TaskHandoffOptions } from "../../shared/conversation-handoff-model";
import { CONVERSATION_SOURCE_LABELS } from "../../shared/conversation-import-model";
import { agentPromptMayHaveLanded } from "../../shared/agent-prompt-delivery";
import { getTaskTitle, isCoordinatorTask } from "../../shared/types";
import { toast } from "../toast";
import { launchFailureHintKey } from "../../shared/launch-failure";
import { api } from "../rpc";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { useToggleFavorite } from "../hooks/useToggleFavorite";
import { useT } from "../i18n";
import HelpSpot from "./HelpSpot";
import { trackAgentLaunched, trackEvent } from "../analytics";
import { agentTelemetryId } from "../../shared/telemetry-agent";
import { leaveLaunchForAccountSettings } from "./AgentAccountIndicator";
import { useDev3LaunchBlocked } from "../harness/use-dev3-launch";
import AgentConfigPicker from "./AgentConfigPicker";
import AgentPickerSkeleton from "./AgentPickerSkeleton";
import MemoryPressureBanner from "./MemoryPressureBanner";
import { useDialogKeyboardGuard } from "../utils/dialog-keyboard-guard";
import { isTopmostTrap, useFocusTrap } from "../utils/useFocusTrap";
import { requestTaskTerminalFocus } from "../terminal-focus-request";
import { notifyTmuxWindowsChanged } from "../terminal-window-nav";
import { useReducedMotion } from "../utils/useReducedMotion";
import { useTaskPaneState } from "../hooks/useTaskPaneState";
import { fetchPaneState } from "../pane-state-bus";
import Select from "./Select";

const NOT_INSTALLED_ID = "spawn-agent-not-installed";

interface SpawnAgentModalProps {
	task: Task;
	project: Project;
	onClose: () => void;
	/** Migrate to dev3: the same dialog, fixed to a dev3 chat that continues this conversation and then becomes primary. */
	migrate?: boolean;
}

function SpawnAgentModal({ task, project, onClose, migrate = false }: SpawnAgentModalProps) {
	const t = useT();
	// A spawned agent owns the keyboard from here on, so the trap must not pull
	// focus back to the "+ Agent" button — that is the extra click this removes.
	const spawnedRef = useRef(false);
	const trapRef = useFocusTrap<HTMLDivElement>({ shouldRestoreFocus: () => !spawnedRef.current });
	// A held Enter from the gesture that opened this must not launch agents.
	useDialogKeyboardGuard(trapRef);
	const reducedMotion = useReducedMotion();
	const errorRef = useRef<HTMLDivElement>(null);
	const [agents, setAgents] = useState<CodingAgent[]>([]);
	const [globalSettings, setGlobalSettings] = useState<GlobalSettings | null>(null);
	const [agentId, setAgentId] = useState<string | null>(null);
	const [configId, setConfigId] = useState<string | null>(null);
	// Per-launch account (undefined → the registry default preselect).
	const [accountId, setAccountId] = useState<string | null | undefined>(undefined);
	// A new agent in the task starts on the task's own AWS account.
	const [bedrockProfile, setBedrockProfile] = useState<string | null | undefined>(task.bedrockProfile);
	const [thinkingLevel, setThinkingLevel] = useState<HarnessThinkingLevel | null | undefined>();
	const nativeChat = agentId === DEV3_AGENT_ID;
	const accountBlocked = useDev3LaunchBlocked([{ agentId, accountId, configId, harnessThinkingLevel: thinkingLevel }], project.id);
	const chatBlocked = accountBlocked;
	const [spawning, setSpawning] = useState(false);
	// A double click lands before the disabled state renders; one migration per dialog.
	const migratingRef = useRef(false);
	const [error, setError] = useState<string | null>(null);
	const [agentAvailability, setAgentAvailability] = useState<AgentCheckResult[]>([]);
	// Null until the scan answers, and null forever when this task has no parseable
	// transcript — the option is then not offered rather than offered and failing.
	const [handoffOptions, setHandoffOptions] = useState<TaskHandoffOptions | null>(null);
	const [handoffScanned, setHandoffScanned] = useState(false);
	const [handoff, setHandoff] = useState(migrate);
	// The user's next message after the retelling; only ever sent with a handoff.
	const [instruction, setInstruction] = useState("");
	// The agent the user picked to retell; null keeps the default below.
	const [pickedSourcePaneId, setSourcePaneId] = useState<string | null>(null);
	const [asMain, setAsMain] = useState(false);
	const [closeSource, setCloseSource] = useState(false);
	const paneState = useTaskPaneState(task.id);
	// Asked here too: with a chat open no terminal control is mounted to poll it.
	useEffect(() => {
		void fetchPaneState(task.id).catch(() => {});
	}, [task.id]);
	// Taking over and closing the source rewrite the tmux pane registry; the native backend has none.
	const takeoverSupported = paneState?.backend === "tmux";
	// A dev3 task keeps its own conversation: only a terminal agent joins it, with no handoff.
	const joinsDev3 = isDev3Variant(task);
	const availableAgents = joinsDev3 || task.terminalBackend === "native" || paneState?.backend === "native" ? withoutDev3Agent(agents) : agents;

	useEffect(() => {
		if (joinsDev3) {
			setHandoffScanned(true);
			return;
		}
		api.request.previewTaskHandoff({ taskId: task.id, projectId: project.id })
			.then(setHandoffOptions)
			.catch(() => {})
			.finally(() => setHandoffScanned(true));
	}, [task.id, project.id, joinsDev3]);

	// Default to the agent the user is looking at, else the one that wrote the newest conversation.
	// Derived on every render, so a pane state that answers after the handoff scan still counts.
	const sources = handoffOptions?.sources ?? [];
	const newestSource = sources.find((source) => source.preview.sessionId === handoffOptions?.newest.sessionId);
	const defaultSource = sources.length > 1
		? sources.find((source) => source.paneId === paneState?.activePaneId) ?? newestSource ?? sources[0]
		: undefined;
	const sourcePaneId = pickedSourcePaneId ?? defaultSource?.paneId ?? null;

	const selectedSource: HandoffSourceOption | undefined = sourcePaneId
		? sources.find((source) => source.paneId === sourcePaneId)
		: newestSource;
	const handoffPreview: HandoffPreview | null = selectedSource?.preview ?? handoffOptions?.newest ?? null;
	// Migrating continues a conversation: with none to read there is nothing to migrate.
	const nothingToMigrate = migrate && handoffScanned && !handoffPreview;
	// With no running source there is nothing to close.
	const closing = closeSource && !!selectedSource;
	// Closing the main agent hands its role to the new one, or the task would have no main agent.
	const closingMain = closing && selectedSource?.main === true;
	const takesMain = asMain || closingMain;

	useEffect(() => {
		api.request.checkAgentAvailability().then(setAgentAvailability).catch(() => {});
		Promise.all([
			api.request.getAgents(),
			api.request.getGlobalSettings(),
		]).then(([served, gs]) => {
			// Keep the default a terminal agent. A native chat is always an explicit pick.
			const a = withoutDev3Agent(served);
			setAgents(served);
			setGlobalSettings(gs);
			if (migrate) {
				setAgentId(DEV3_AGENT_ID);
				const start = dev3Start(gs, { coordinator: isCoordinatorTask(task), foreignCode: task.foreignCode });
				setConfigId(start.configId);
				setAccountId(start.accountId);
				return;
			}

			// Set defaults
			let defaultAgentId: string | null = gs.defaultAgentId ?? null;
			let agent = defaultAgentId ? a.find((ag) => ag.id === defaultAgentId) : null;
			if (!agent && a.length > 0) {
				agent = a[0];
				defaultAgentId = agent.id;
			}
			setAgentId(defaultAgentId);
			// Only use gs.defaultConfigId if it belongs to the resolved agent
			const globalConfig = gs.defaultConfigId && agent?.configurations.some((c) => c.id === gs.defaultConfigId)
				? gs.defaultConfigId
				: null;
			setConfigId(
				globalConfig ??
				agent?.defaultConfigId ??
				agent?.configurations[0]?.id ??
				null,
			);
		}).catch(() => {});
	}, []);

	useEscapeKey(onClose);
	useEffect(() => {
		function handleKey(e: KeyboardEvent) {
			if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
				// A control already handled it (a Select picking a row that opens a dialog),
				// or a dialog opened over this one (Connect a provider) owns the key.
				if (e.defaultPrevented || !isTopmostTrap(trapRef.current)) return;
				// Only an "implicit" Enter (nothing interactive focused) should spawn.
				// The agent/config pickers render as <button> (Select.tsx), so a
				// keyboard user tab-focusing one and pressing Enter must open that
				// control, not spawn an agent.
				const el = document.activeElement as HTMLElement | null;
				const tag = el?.tagName;
				if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON" || tag === "SELECT" || tag === "A" || el?.isContentEditable) return;
				if (!spawning && globalSettings) handleSpawn();
			}
		}
		window.addEventListener("keydown", handleKey);
		return () => window.removeEventListener("keydown", handleKey);
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [spawning, globalSettings, agentId, configId, accountId, bedrockProfile, handoff, instruction, sourcePaneId, asMain, closeSource, thinkingLevel, chatBlocked, nothingToMigrate]);

	const handleToggleFavorite = useToggleFavorite(setGlobalSettings);

	const handoffIndent = migrate ? "" : "ml-[1.625rem] mt-2.5";
	const renderNewChatControls = (gs: GlobalSettings) => (
		<>
							<AgentConfigPicker
								idPrefix="spawn"
								launching={spawning}
								projectId={project.id}
								agents={migrate ? availableAgents.filter((agent) => agent.id === DEV3_AGENT_ID) : availableAgents}
								agentId={agentId}
								configId={configId}
								dev3Start={dev3SwitchStart(gs, { coordinator: false, foreignCode: task.foreignCode })}
								agentAvailability={agentAvailability}
								onChange={(next) => {
									if (next.agentId !== agentId) setThinkingLevel(undefined);
									setAgentId(next.agentId);
									setConfigId(next.configId);
								}}
								thinkingLevel={thinkingLevel}
								onThinkingLevelChange={setThinkingLevel}
								accountId={accountId}
								onAccountChange={setAccountId}
								bedrockProfile={bedrockProfile}
								onBedrockProfileChange={setBedrockProfile}
								onAddAccount={() => leaveLaunchForAccountSettings(onClose, t("launch.accountAddLeaving"))}
								pxpipeProxyEnabled={gs.pxpipeProxyEnabled ?? false}
								showFavorites={!migrate}
								showHarness={!migrate}
								favorites={gs.favorites ?? []}
								onToggleFavorite={handleToggleFavorite}
							/>

							{/* Hand the running conversation over. Rendered only when there is
							    one to hand over, so it is never a control that fails on click. */}
							{nothingToMigrate && (
								<p role="status" className="rounded-lg border border-edge bg-raised px-3 py-2.5 text-fg-2 text-sm">{t("harness.migrateNoConversation")}</p>
							)}
							{handoffPreview && (
								<div className={migrate ? "space-y-3" : "rounded-lg border border-edge bg-raised px-3 py-2.5"}>
									{/* Migrating always hands off; its choice above already says so. */}
									{!migrate && (
									<label className="flex items-start gap-2.5 cursor-pointer">
										<input
											type="checkbox"
											checked={handoff}
											onChange={(e) => {
												setHandoff(e.target.checked);
												// An unticked handoff sends no instruction, so none may linger to reappear later.
												if (!e.target.checked) {
													setInstruction("");
													setAsMain(false);
													setCloseSource(false);
												}
											}}
											className="w-4 h-4 mt-0.5 rounded accent-accent shrink-0"
											data-testid="spawn-agent-handoff"
										/>
										<span>
											<span className="text-fg text-sm font-medium block">{t("spawnAgent.handoff")}</span>
											<span className="text-fg-3 text-xs block mt-0.5">
												{nativeChat ? t("harness.addChatHint", { agent: CONVERSATION_SOURCE_LABELS[handoffPreview.source] }) : t.plural("spawnAgent.handoffDesc", handoffPreview.turns, {
													agent: CONVERSATION_SOURCE_LABELS[handoffPreview.source],
													count: handoffPreview.turns,
												})}
											</span>
										</span>
									</label>
									)}
									{handoff && sources.length > 1 && (takeoverSupported || migrate) && (
										<div className={handoffIndent}>
											<label htmlFor="spawn-agent-source" className="text-fg-2 text-xs font-medium block">
												{t("spawnAgent.sourceLabel")}
											</label>
											<div className="mt-1">
												<Select
													id="spawn-agent-source"
													value={sourcePaneId ?? ""}
													options={sources.map((source) => ({
														value: source.paneId,
														label: t(source.main ? "spawnAgent.sourceOptionMain" : "spawnAgent.sourceOption", { agent: source.agent, pane: source.paneId }),
													}))}
													onChange={(value) => setSourcePaneId(value || null)}
												/>
											</div>
										</div>
									)}
									{handoff && takeoverSupported && !migrate && (
										<div className="ml-[1.625rem] mt-2.5 space-y-1.5">
											<label className={`flex items-start gap-2.5 ${closingMain ? "cursor-default" : "cursor-pointer"}`}>
												<input
													type="checkbox"
													checked={takesMain}
													disabled={closingMain}
													onChange={(e) => setAsMain(e.target.checked)}
													aria-describedby={closingMain ? "spawn-agent-as-main-locked" : undefined}
													className="w-4 h-4 mt-0.5 rounded accent-accent shrink-0 disabled:opacity-60"
													data-testid="spawn-agent-as-main"
												/>
												<span>
													<span className="text-fg text-xs font-medium block">{t("spawnAgent.asMain")}</span>
													<span id="spawn-agent-as-main-locked" className="text-fg-3 text-xs block mt-0.5">
														{t(closingMain ? "spawnAgent.asMainLocked" : nativeChat ? "harness.asMainDesc" : "spawnAgent.asMainDesc")}
													</span>
												</span>
											</label>
											{selectedSource && (
												<label className="flex items-start gap-2.5 cursor-pointer">
													<input
														type="checkbox"
														checked={closeSource}
														onChange={(e) => setCloseSource(e.target.checked)}
														className="w-4 h-4 mt-0.5 rounded accent-accent shrink-0"
														data-testid="spawn-agent-close-source"
													/>
													<span>
														<span className="text-fg text-xs font-medium block">
															{t("spawnAgent.closeSourceNamed", { agent: selectedSource.agent })}
														</span>
														<span className="text-fg-3 text-xs block mt-0.5">{t(nativeChat ? "harness.closeSourceDesc" : "spawnAgent.closeSourceDesc")}</span>
													</span>
												</label>
											)}
										</div>
									)}
									{handoff && (
										<div className={handoffIndent}>
											<label htmlFor="spawn-agent-instruction" className="text-fg-2 text-xs font-medium block">
												{t("spawnAgent.instructionLabel")}
											</label>
											<textarea
												id="spawn-agent-instruction"
												rows={3}
												value={instruction}
												onChange={(e) => setInstruction(e.target.value)}
												placeholder={t("spawnAgent.instructionPlaceholder")}
												aria-describedby="spawn-agent-instruction-hint"
												className="mt-1 w-full resize-y rounded-md border border-edge bg-elevated px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-muted outline-none focus:border-accent"
												data-testid="spawn-agent-instruction"
											/>
											<p id="spawn-agent-instruction-hint" className="text-fg-3 text-xs mt-1">
												{t(migrate || (nativeChat && takeoverSupported && takesMain) ? "harness.migrateInstructionHint" : nativeChat ? "harness.instructionHint" : "spawnAgent.instructionHint")}
											</p>
										</div>
									)}
								</div>
							)}
		</>
	);
	const migrateExplain = handoffPreview
		? t("harness.migrateExplain", { agent: CONVERSATION_SOURCE_LABELS[handoffPreview.source] })
		: t("harness.migrateExplainPlain");

	// A failed spawn is otherwise silent for screen readers: role="alert" announces
	// it, and focus lands on it so the reason is reachable without hunting.
	useEffect(() => {
		if (error) errorRef.current?.focus();
	}, [error]);

	async function handleMigrate() {
		const nextInstruction = instruction.trim();
		const { chatId, existing } = await api.request.addHarnessChat({
			taskId: task.id, projectId: project.id, configId, accountId, thinkingLevel, handoff: true, migrate: true,
			...(sourcePaneId ? { handoffFromPaneId: sourcePaneId } : {}),
			...(nextInstruction ? { prompt: nextInstruction } : {}),
		});
		if (existing) toast.info(t("harness.migrateAlready"), { taskId: task.id });
		trackEvent("migrate_to_dev3", { existing: !!existing });
		spawnedRef.current = true;
		requestComposerEntry(harnessConversationKey(task.id, chatId));
		focusHarnessChat(task.id, chatId, existing ? undefined : nextInstruction);
		onClose();
	}

	async function handleSpawn() {
		if (agentNotInstalled || chatBlocked || nothingToMigrate || spawning) return;
		setSpawning(true);
		setError(null);
		if (migrate) {
			if (migratingRef.current) return;
			migratingRef.current = true;
			try {
				await handleMigrate();
			} catch (err) {
				migratingRef.current = false;
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				setSpawning(false);
			}
			return;
		}
		const nextInstruction = handoff ? instruction.trim() : "";
		// Only the user's own tick: the host infers the takeover from who is main then, not from this preview.
		const choices = handoff && takeoverSupported
			? { ...(asMain ? { asMain: true } : {}), ...(closing ? { closeSource: true } : {}) }
			: {};
		const takeover = handoff && takeoverSupported
			? { ...(sourcePaneId && sources.length > 1 ? { handoffFromPaneId: sourcePaneId } : {}), ...choices }
			: {};
		try {
			if (nativeChat) {
				// Closing needs a named pane, even when the user never picked a source.
				const chatSource = handoff ? sourcePaneId ?? ("closeSource" in choices ? selectedSource?.paneId : undefined) : undefined;
				const { chatId } = await api.request.addHarnessChat({
					taskId: task.id, projectId: project.id, configId, accountId, thinkingLevel, handoff,
					...(chatSource ? { handoffFromPaneId: chatSource } : {}),
					...choices,
					...(nextInstruction ? { prompt: nextInstruction } : {}),
				});
				spawnedRef.current = true;
				// The chat shows once the host's task update lands, later than a click counts as opening it.
				requestComposerEntry(harnessConversationKey(task.id, chatId));
				focusHarnessChat(task.id, chatId, nextInstruction);
				onClose();
				return;
			}
			const result = await api.request.spawnAgentInTask({
				taskId: task.id,
				projectId: project.id,
				agentId,
				configId,
				accountId,
				bedrockProfile,
				handoff,
				...takeover,
				focus: true,
				...(nextInstruction ? { prompt: nextInstruction } : {}),
			});
			// The pane is up either way; only the pointer into the retelling can still
			// have failed, and that is the difference between a takeover and a fresh
			// agent sitting in the same worktree. Say which one happened.
			if (result?.handoff && !agentPromptMayHaveLanded(result.handoff.delivery)) {
				toast.error(t("spawnAgent.handoffNotDelivered", { path: result.handoff.path }));
			} else if (result?.handoff) {
				toast.success(t("spawnAgent.handoffSent"));
			}
			if (closing && result && !result.closingSource) toast.info(t("spawnAgent.sourceNotClosed"));
			trackEvent("spawn_extra_agent", { agent_id: agentId ? agentTelemetryId(agentId) : "default", handoff, as_main: !!result?.main, close_source: !!result?.closingSource });
			trackAgentLaunched(agents, agentId, configId);
			spawnedRef.current = true;
			// The terminal holds this until the new pane is attachable, then types
			// straight into it — the user's next keystroke is the agent's prompt.
			clearTaskTerminalEnded(task.id);
			focusHarnessChat(task.id, null);
			notifyTmuxWindowsChanged(task.id);
			requestTaskTerminalFocus(task.id);
			onClose();
		} catch (err) {
			setError(String(err));
		} finally {
			setSpawning(false);
		}
	}

	const selectedAgent = agents.find((a) => a.id === agentId);
	const selectedAvailability = agentAvailability.find((a) => a.agentId === agentId);
	const agentNotInstalled = !nativeChat && selectedAvailability ? !selectedAvailability.installed : false;
	// "Not ready" (missing agent / still loading) must not look like "in flight",
	// which keeps full colour and gets a spinner instead.
	const notReady = agentNotInstalled || chatBlocked || nothingToMigrate || !globalSettings;
	const pressFeedback = reducedMotion
		? "transition-colors"
		: "transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.96]";

	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 glass-scrim"
			onClick={onClose}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="spawn-agent-title"
				tabIndex={-1}
				className="glass-dialog rounded-2xl shadow-2xl shadow-black/50 border border-edge-active w-full max-w-2xl mx-4 max-h-[95dvh] overflow-y-auto outline-none"
				onClick={(e) => e.stopPropagation()}
			>
				{/* Header */}
				<div className="px-6 py-4 border-b border-edge">
					<div className="flex items-center gap-1.5">
						<h2 id="spawn-agent-title" className="text-fg text-lg font-semibold">{t(migrate ? "harness.migrate" : "spawnAgent.title")}</h2>
						{migrate ? <HelpSpot topicId="modal.migrate-to-dev3" /> : <HelpSpot topicId="modal.spawn-agent" />}
					</div>
					<p className="text-fg-3 text-sm mt-1 truncate">{getTaskTitle(task)}</p>
				</div>

				{/* Memory notice — this dialog starts exactly one more agent. */}
				<div className="px-6 pt-3 empty:hidden">
					<MemoryPressureBanner launchCount={1} />
				</div>

				{/* Content */}
				{globalSettings ? (
					<div className="px-6 py-4 space-y-3">
						{migrate && <p id="migrate-explain" className="text-fg-2 text-sm">{migrateExplain}</p>}
						{joinsDev3 && <p data-testid="spawn-agent-joins-dev3" className="text-fg-2 text-sm">{t("spawnAgent.joinsDev3")}</p>}
						{renderNewChatControls(globalSettings)}

						{/* Warning for uninstalled agents */}
						{agentNotInstalled && selectedAgent && (
							<div id={NOT_INSTALLED_ID} className="p-3 rounded-lg bg-warning/10 border border-warning/20">
								<p className="text-warning-strong text-xs font-medium mb-1">
									{t("spawnAgent.notInstalled", { name: selectedAgent.name })}
								</p>
								{selectedAvailability?.installCommand && (
									<code className="text-warning-strong bg-warning/10 px-2 py-0.5 rounded text-xs font-mono">
										{selectedAvailability.installCommand}
									</code>
								)}
							</div>
						)}
					</div>
				) : (
					<div className="px-6 py-4">
						<AgentPickerSkeleton />
					</div>
				)}

				{/* Error */}
				{error && (
					<div ref={errorRef} role="alert" tabIndex={-1} className="px-6 py-2 text-danger text-sm outline-none">
						{migrate ? t("harness.migrateFailed", { error }) : t("spawnAgent.failed", { error })}
						<span className="text-fg-3 block">{migrate ? t("harness.migrateFailedHint") : t(launchFailureHintKey(error))}</span>
					</div>
				)}

				{/* Footer */}
				<div className="px-6 py-4 border-t border-edge flex items-center justify-end gap-3">
					<button
						onClick={onClose}
						className={`text-fg-3 hover:text-fg text-sm px-3 py-1.5 disabled:opacity-50 ${pressFeedback}`}
						disabled={spawning}
					>
						{t("kanban.cancel")}
					</button>
					{/* Not-installed keeps the button focusable (aria-disabled) so its
					    reason is announced; only the in-flight case is natively disabled. */}
					<button
						data-testid="spawn-agent-submit"
						onClick={handleSpawn}
						disabled={spawning || !globalSettings}
						aria-disabled={agentNotInstalled || chatBlocked || nothingToMigrate || undefined}
						aria-describedby={agentNotInstalled && selectedAgent ? NOT_INSTALLED_ID : undefined}
						className={`text-sm font-medium px-5 py-2 rounded-xl inline-flex items-center gap-2 ${pressFeedback} ${
							notReady
								? "bg-elevated text-fg-muted border border-edge cursor-not-allowed"
								: "bg-accent-fill hover:bg-accent-fill-hover text-white"
						}`}
					>
						{spawning && (
							<span
								className={`h-3 w-3 rounded-full border-2 border-white/30 border-t-white${reducedMotion ? "" : " animate-spin"}`}
								aria-hidden="true"
							/>
						)}
						{spawning
							? t(migrate ? "harness.migrating" : "spawnAgent.spawning")
							: migrate
								? t("harness.migrateSubmit")
								: t("spawnAgent.spawn")}
					</button>
				</div>
			</div>
		</div>
	);
}

export default SpawnAgentModal;
