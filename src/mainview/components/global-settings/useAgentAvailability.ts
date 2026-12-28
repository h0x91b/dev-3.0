import { useCallback, useRef, useState } from "react";
import type { AgentCheckResult } from "../../../shared/types";
import { api } from "../../rpc";

export interface AgentAvailability {
	/** An agent without a result is unknown, not missing. */
	results: AgentCheckResult[];
	checking: boolean;
	reload: () => void;
}

/** Which terminal agents are installed here. The settings page keeps it, so an agent's page and the list agree. */
export function useAgentAvailability(): AgentAvailability {
	const [results, setResults] = useState<AgentCheckResult[]>([]);
	const [checking, setChecking] = useState(false);
	const latest = useRef(0);
	const reload = useCallback(() => {
		const run = ++latest.current;
		setChecking(true);
		api.request
			.checkAgentAvailability()
			.then((next) => run === latest.current && setResults(next))
			.catch(() => {})
			.finally(() => run === latest.current && setChecking(false));
	}, []);
	return { results, checking, reload };
}
