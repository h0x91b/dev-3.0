import { useEffect, useId, useState, type ReactNode } from "react";
import { DEV3_AGENT, DEV3_AGENT_ID } from "../../../shared/dev3-agent";
import type { HarnessAccountsState } from "../../../shared/harness-accounts";
import type { CodingAgent } from "../../../shared/types";
import type { TFunction } from "../../i18n";
import { api } from "../../rpc";
import type { AgentAvailability } from "./useAgentAvailability";

/** Terminal agents in view at once, so the default choices below stay on a 13-inch screen. The rest is folded. */
const OPEN_ROWS = 3;
const LIST = "divide-y divide-edge/50 rounded-xl border border-edge bg-glass-card overflow-hidden";
/** dev3's own agent stands out a little from the terminal agents below it. */
const OWN_CARD = "rounded-xl border border-accent/40 bg-accent/10 overflow-hidden";
const CAPTION = "text-fg-3 text-xs font-semibold uppercase tracking-wide";
const ROW = "flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left transition-colors hover:bg-elevated-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent";

function Badge({ tone, children }: { tone: "success" | "danger" | "warning"; children: ReactNode }) {
	const colors = { success: "bg-success/15 text-success", danger: "bg-danger/15 text-danger", warning: "bg-warning/15 text-warning-strong" };
	return <span className={`rounded px-1.5 py-0.5 text-xs ${colors[tone]}`}>{children}</span>;
}

function Chevron({ open }: { open?: boolean }) {
	return (
		<svg aria-hidden="true" className={`size-4 shrink-0 text-fg-3 transition-transform ${open === undefined ? "rtl:rotate-180" : open ? "-rotate-90" : "rotate-90"}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
			<path d="m9 6 6 6-6 6" />
		</svg>
	);
}

/** Accounts dev3 Agent is signed in with; null until the host answers. */
export function useDev3SignedInAccounts(enabled: boolean): number | null {
	const [count, setCount] = useState<number | null>(null);
	useEffect(() => {
		if (!enabled) return;
		let live = true;
		const apply = (state: HarnessAccountsState) => live && setCount(state.accounts.filter((account) => account.signIns.length > 0).length);
		const load = () => void api.request.listHarnessAccounts({}).then(apply, () => {});
		load();
		window.addEventListener("rpc:harnessAccountsChanged", load);
		return () => {
			live = false;
			window.removeEventListener("rpc:harnessAccountsChanged", load);
		};
	}, [enabled]);
	return count;
}

/** Every agent dev3 can start: its own, then the terminal agents, the installed ones first and the rest folded. A row opens that agent's page. */
export default function AgentList({ t, agents, dev3On, availability, onOpenAgent, onAddAgent }: {
	t: TFunction;
	agents: CodingAgent[];
	dev3On: boolean;
	availability: AgentAvailability;
	onOpenAgent: (agentId: string) => void;
	onAddAgent: () => void;
}) {
	const accounts = useDev3SignedInAccounts(dev3On);
	const [showMore, setShowMore] = useState(false);
	const moreId = useId();
	const resultOf = (agent: CodingAgent) => availability.results.find((item) => item.agentId === agent.id);
	const isMissing = (agent: CodingAgent) => resultOf(agent)?.installed === false;
	const present = agents.filter((agent) => !isMissing(agent));
	const shown = present.slice(0, OPEN_ROWS);
	const more = [...present.slice(OPEN_ROWS), ...agents.filter(isMissing)];

	const agentRow = (agent: CodingAgent) => {
		const result = resultOf(agent);
		return (
			<li key={agent.id}>
				<button type="button" data-agent-row={agent.id} onClick={() => onOpenAgent(agent.id)} className={ROW}>
					<span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
						<span className="text-fg text-sm font-semibold">{agent.name}</span>
						<span className="text-fg-3 text-xs font-mono">{agent.baseCommand}</span>
						{result && <Badge tone={result.installed ? "success" : "danger"}>{t(result.installed ? "settings.agentInstalled" : "settings.agentNotInstalled")}</Badge>}
						{result && (result.customPathError || result.customPathStale) && <Badge tone="warning">{t("settings.agentPathNotFound")}</Badge>}
					</span>
					<span className="shrink-0 text-xs text-fg-3 tabular-nums">{t.plural("settings.presetCount", agent.configurations.length)}</span>
					<Chevron />
				</button>
			</li>
		);
	};

	return (
		<div className="space-y-5">
			{dev3On && (
				<div>
					<h3 className={`${CAPTION} mb-2`}>{t("settings.agentsBuiltIn")}</h3>
					<div className={OWN_CARD}>
						<button type="button" data-agent-row={DEV3_AGENT_ID} onClick={() => onOpenAgent(DEV3_AGENT_ID)} className={`${ROW} rounded-xl`}>
							<span className="min-w-0 flex-1">
								<span className="flex flex-wrap items-center gap-2">
									<span className="text-accent-emphasis text-sm font-semibold">{DEV3_AGENT.name}</span>
									{accounts !== null && <Badge tone={accounts ? "success" : "warning"}>{accounts ? t.plural("settings.dev3AgentAccounts", accounts) : t("harnessAccounts.notSignedIn")}</Badge>}
								</span>
								<span className="mt-0.5 block text-xs text-fg-3 text-pretty">{t("settings.dev3AgentRowDesc")}</span>
							</span>
							<span className="shrink-0 text-xs text-fg-3">{t("settings.dev3AgentRowOpen")}</span>
							<Chevron />
						</button>
					</div>
				</div>
			)}
			<div>
				<h3 className={CAPTION}>{t("settings.terminalAgents")}</h3>
				<p className="mb-2 mt-1 text-xs text-fg-3 text-pretty">{t("settings.terminalAgentsDesc")}</p>
				<ul className={LIST}>
					{shown.map(agentRow)}
					{more.length > 0 && (
						<li>
							<button type="button" aria-expanded={showMore} aria-controls={moreId} onClick={() => setShowMore((open) => !open)} className={ROW} data-testid="agents-more">
								<span className="min-w-0 flex-1">
									<span className="block text-fg-2 text-sm">{t.plural(more.every(isMissing) ? "settings.agentsMoreNotInstalled" : "settings.agentsMore", more.length)}</span>
									{!showMore && <span className="block truncate text-xs text-fg-3">{more.map((agent) => agent.name).join(", ")}</span>}
								</span>
								<Chevron open={showMore} />
							</button>
							<ul id={moreId} hidden={!showMore} className="divide-y divide-edge/50 border-t border-edge/50">
								{more.map(agentRow)}
							</ul>
						</li>
					)}
				</ul>
				<div className="mt-1 flex items-center gap-3">
					<button type="button" onClick={onAddAgent} className="px-4 py-2 text-accent text-sm font-semibold hover:bg-accent/10 rounded-lg transition-colors">
						+ {t("settings.addAgent")}
					</button>
					<button type="button" onClick={availability.reload} disabled={availability.checking} className="px-4 py-2 text-fg-3 text-sm hover:text-fg hover:bg-elevated rounded-lg transition-colors disabled:opacity-50">
						{t("settings.recheckAgents")}
					</button>
				</div>
			</div>
		</div>
	);
}
