import { useEffect, useRef, useState } from "react";
import { withoutDev3Agent } from "../../shared/dev3-agent";
import type { AgentCheckResult, CodingAgent, GlobalSettings, Project, Task } from "../../shared/types";
import { api } from "../rpc";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { useToggleFavorite } from "../hooks/useToggleFavorite";
import { useT } from "../i18n";
import HelpSpot from "./HelpSpot";
import { trackAgentLaunched, trackEvent } from "../analytics";
import { agentTelemetryId } from "../../shared/telemetry-agent";
import { leaveLaunchForAccountSettings } from "./AgentAccountIndicator";
import AgentConfigPicker from "./AgentConfigPicker";
import { useDialogKeyboardGuard } from "../utils/dialog-keyboard-guard";
import { isTopmostTrap, useFocusTrap } from "../utils/useFocusTrap";

interface BugHuntersLightboxProps {
	task: Task;
	project: Project;
	onClose: () => void;
}

const MIN_HUNTERS = 1;
const MAX_HUNTERS = 6;
const DEFAULT_HUNTERS = 3;

function BugHuntersLightbox({ task, project, onClose }: BugHuntersLightboxProps) {
	const t = useT();
	const [agents, setAgents] = useState<CodingAgent[]>([]);
	const [globalSettings, setGlobalSettings] = useState<GlobalSettings | null>(null);
	const [agentId, setAgentId] = useState<string | null>(null);
	const [configId, setConfigId] = useState<string | null>(null);
	// One per-launch account shared by all N hunters (undefined → default preselect).
	const [accountId, setAccountId] = useState<string | null | undefined>(undefined);
	// Unset: the hunters use the task's AWS profile.
	const [bedrockProfile, setBedrockProfile] = useState<string | null | undefined>(undefined);
	const [count, setCount] = useState<number>(DEFAULT_HUNTERS);
	const [launching, setLaunching] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [agentAvailability, setAgentAvailability] = useState<AgentCheckResult[]>([]);

	useEffect(() => {
		api.request.checkAgentAvailability().then(setAgentAvailability).catch(() => {});
		Promise.all([
			api.request.getAgents(),
			api.request.getGlobalSettings(),
		]).then(([served, gs]) => {
			// Spawned agents are terminal panes: dev3 is neither offered nor a fallback default.
			const a = withoutDev3Agent(served);
			setAgents(a);
			setGlobalSettings(gs);

			let defaultAgentId: string | null = gs.defaultAgentId ?? null;
			let agent = defaultAgentId ? a.find((ag) => ag.id === defaultAgentId) : null;
			if (!agent && a.length > 0) {
				agent = a[0];
				defaultAgentId = agent.id;
			}
			setAgentId(defaultAgentId);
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

	// After a launch the next keys belong to the terminal, not to the button that opened this.
	const spawnedRef = useRef(false);
	const trapRef = useFocusTrap<HTMLDivElement>({ shouldRestoreFocus: () => !spawnedRef.current });
	// A held Enter from the gesture that opened this must not launch agents.
	useDialogKeyboardGuard(trapRef);
	useEscapeKey(onClose);
	useEffect(() => {
		function handleKey(e: KeyboardEvent) {
			if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
				// A control already handled it (a Select picking a row that opens a dialog),
				// or a dialog opened over this one (Connect a provider) owns the key.
				if (e.defaultPrevented || !isTopmostTrap(trapRef.current)) return;
				// A focused control keeps its own Enter: Cancel must cancel, and the pickers must open.
				const el = document.activeElement as HTMLElement | null;
				const tag = el?.tagName;
				if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON" || tag === "SELECT" || tag === "A" || el?.isContentEditable) return;
				if (!launching && globalSettings) handleLaunch();
			}
		}
		window.addEventListener("keydown", handleKey);
		return () => window.removeEventListener("keydown", handleKey);
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [launching, globalSettings, agentAvailability, agentId, configId, count, accountId, bedrockProfile]);

	const handleToggleFavorite = useToggleFavorite(setGlobalSettings);

	async function handleLaunch() {
		if (agentNotInstalled) return;
		setLaunching(true);
		setError(null);
		try {
			const result = await api.request.spawnBugHuntersInTask({
				taskId: task.id,
				projectId: project.id,
				agentId,
				configId,
				count,
				accountId,
				bedrockProfile,
			});
			trackEvent("bug_hunters_spawned", {
				agent_id: agentId ? agentTelemetryId(agentId) : "default",
				count: result.spawned,
			});
			// One launch event per hunter actually spawned (all share the same agent/config).
			for (let i = 0; i < result.spawned; i++) {
				trackAgentLaunched(agents, agentId, configId);
			}
			spawnedRef.current = true;
			onClose();
		} catch (err) {
			setError(String(err));
		}
		setLaunching(false);
	}

	const selectedAgent = agents.find((a) => a.id === agentId);
	const selectedAvailability = agentAvailability.find((a) => a.agentId === agentId);
	const agentNotInstalled = selectedAvailability ? !selectedAvailability.installed : false;

	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 glass-scrim"
			onClick={onClose}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="bug-hunters-title"
				tabIndex={-1}
				className="glass-dialog rounded-2xl shadow-2xl shadow-black/50 border border-edge-active w-full max-w-xl mx-4 overflow-hidden outline-none"
				onClick={(e) => e.stopPropagation()}
			>
				{/* Header */}
				<div className="px-6 py-4 border-b border-edge flex items-center gap-2">
					<span
						className="text-xl leading-none text-danger"
						style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
						aria-hidden
					>
						{""}
					</span>
					<div className="min-w-0">
						<h2 id="bug-hunters-title" className="text-fg text-lg font-semibold">{t("bugHunters.title")}</h2>
						<p className="text-fg-3 text-xs mt-0.5">{t("bugHunters.subtitle")}</p>
					</div>
					<HelpSpot topicId="modal.bug-hunters" />
				</div>

				{/* Content */}
				{globalSettings ? (
					<div className="px-6 py-4 space-y-4">
						{/* Hunter count */}
						<div>
							<div className="flex items-center justify-between mb-1.5">
								<label htmlFor="bughunt-count" className="text-xs text-fg-3">
									{t("bugHunters.countLabel")}
								</label>
								<span className="text-accent text-sm font-mono font-semibold tabular-nums">
									{count}
								</span>
							</div>
							<input
								id="bughunt-count"
								type="range"
								min={MIN_HUNTERS}
								max={MAX_HUNTERS}
								step={1}
								value={count}
								onChange={(e) => setCount(Number(e.target.value))}
								className="w-full accent-accent"
							/>
							<div className="flex justify-between mt-1 px-0.5">
								{Array.from({ length: MAX_HUNTERS - MIN_HUNTERS + 1 }, (_, i) => MIN_HUNTERS + i).map((n) => (
									<button
										key={n}
										type="button"
										onClick={() => setCount(n)}
										className={`w-6 h-6 rounded text-xs font-mono transition-colors ${
											n === count
												? "bg-accent-fill text-white"
												: "text-fg-muted hover:text-fg hover:bg-overlay-hover"
										}`}
									>
										{n}
									</button>
								))}
							</div>
						</div>

						{/* Provider → Model → Mode picker */}
						<AgentConfigPicker
							idPrefix="bughunt"
							projectId={project.id}
							agents={agents}
							agentId={agentId}
							configId={configId}
							agentAvailability={agentAvailability}
							onChange={(next) => {
								setAgentId(next.agentId);
								setConfigId(next.configId);
							}}
							accountId={accountId}
							onAccountChange={setAccountId}
							bedrockProfile={bedrockProfile}
							onBedrockProfileChange={setBedrockProfile}
							bedrockProfileInheritLabel={t("columnAgent.awsProfileInherit")}
							onAddAccount={() => leaveLaunchForAccountSettings(onClose, t("launch.accountAddLeaving"))}
							pxpipeProxyEnabled={globalSettings.pxpipeProxyEnabled ?? false}
							showFavorites
							favorites={globalSettings.favorites ?? []}
							onToggleFavorite={handleToggleFavorite}
						/>

						{/* Info note */}
						<div className="p-3 rounded-lg bg-raised border border-edge">
							<p className="text-fg-3 text-xs leading-relaxed">
								{t("bugHunters.explainer")}
							</p>
						</div>

						<div className="p-3 rounded-lg bg-accent/10 border border-accent/20">
							<p className="text-fg text-xs font-medium">{t("bugHunters.nextTitle")}</p>
							<p className="mt-1 text-fg-2 text-xs leading-relaxed">{t("bugHunters.nextStep")}</p>
							<p className="mt-2 rounded-md bg-elevated px-2 py-1.5 text-fg text-micro leading-relaxed font-mono select-text">
								{t("bugHunters.nextPrompt")}
							</p>
						</div>

						{/* Warning for uninstalled agents */}
						{agentNotInstalled && selectedAgent && (
							<div className="p-3 rounded-lg bg-warning/10 border border-warning/20">
								<p className="text-warning-strong text-xs font-medium mb-1">
									{t("spawnAgent.notInstalled", { name: selectedAgent.name })}
								</p>
								{selectedAvailability?.installCommand && (
									<code className="text-warning-strong/80 bg-warning/5 px-2 py-0.5 rounded text-xs font-mono">
										{selectedAvailability.installCommand}
									</code>
								)}
							</div>
						)}
					</div>
				) : (
					<div className="px-6 py-8 flex items-center justify-center">
						<div className="w-2 h-2 rounded-full bg-accent animate-pulse" />
					</div>
				)}

				{/* Error */}
				{error && (
					<div className="px-6 py-2 text-danger text-sm">
						{t("bugHunters.failed", { error })}
					</div>
				)}

				{/* Footer */}
				<div className="px-6 py-4 border-t border-edge flex items-center justify-end gap-3">
					<button
						onClick={onClose}
						className="text-fg-3 hover:text-fg text-sm transition-colors px-3 py-1.5"
						disabled={launching}
					>
						{t("kanban.cancel")}
					</button>
					<button
						onClick={handleLaunch}
						disabled={launching || !globalSettings || agentNotInstalled}
						className="bg-danger-fill hover:bg-danger-fill-hover text-white text-sm font-medium px-5 py-2 rounded-xl transition-colors disabled:opacity-50 flex items-center gap-2"
					>
						<span
							className="text-base-sm leading-none"
							style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
							aria-hidden
						>
							{""}
						</span>
						{launching
							? t("bugHunters.launching")
							: t.plural("bugHunters.launch", count, { count })}
					</button>
				</div>
			</div>
		</div>
	);
}

export default BugHuntersLightbox;
