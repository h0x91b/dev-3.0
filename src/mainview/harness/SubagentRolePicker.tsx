import { useEffect, useRef, useState } from "react";
import { isAutoAccountId } from "../../shared/agent-accounts";
import { DEV3_AGENT, DEV3_AGENT_ID, DEV3_MODE_NEVER_ASK, dev3ConfigId } from "../../shared/dev3-agent";
import type { HarnessThinkingLevel } from "../../shared/harness-conversation";
import type { HarnessSubagentRole, SubagentRolePick } from "../../shared/harness-subagent-roles";
import AgentConfigPicker from "../components/AgentConfigPicker";
import { useAutoPreviews } from "./auto-previews";
import { dev3LaunchProblem, useDev3Launch } from "./use-dev3-launch";

const AGENTS = [DEV3_AGENT];

interface Draft {
	accountId: string | null | undefined;
	configId: string | null;
	thinkingLevel: HarnessThinkingLevel | null;
}

interface SubagentRolePickerProps {
	role: HarnessSubagentRole;
	value: SubagentRolePick | null;
	/** Null while the fields name nobody who can do the role's work; the Account field says why. */
	onChange: (pick: SubagentRolePick | null) => void;
	idPrefix: string;
	busy?: boolean;
	/** The pick is used at once: Auto must have an account with room now. A saved one may wait for its limits to reset. */
	startsNow?: boolean;
}

/** The task launch picker, for one subagent role: model, account and effort. A subagent has no mode of its own, so that field is left out. */
export function SubagentRolePicker({ role, value, onChange, idPrefix, busy = false, startsNow = false }: SubagentRolePickerProps) {
	const [draft, setDraft] = useState<Draft>({ accountId: value?.accountId, configId: dev3ConfigId(DEV3_MODE_NEVER_ASK, value?.model ?? null), thinkingLevel: value?.thinkingLevel ?? null });
	const { thinkingLevel } = draft;
	const needsImages = role === "vision";
	const launch = useDev3Launch(true, draft, { needsImages });
	const { model } = launch;
	const [preview] = useAutoPreviews([model ? { model, thinkingLevel, needsImages } : null]);
	const problem = dev3LaunchProblem(launch, preview);
	const laterAuto = !startsNow && problem === "auto" && preview?.ok === false && preview.why !== "no-account";
	const accountId = isAutoAccountId(draft.accountId) ? draft.accountId : launch.current.account?.id;
	const key = accountId && model && (!problem || laterAuto) ? JSON.stringify([accountId, model.provider, model.id, thinkingLevel]) : null;
	const report = useRef(onChange);
	report.current = onChange;
	useEffect(() => {
		report.current(key && accountId && model ? { accountId, model, thinkingLevel } : null);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- `key` holds every value sent
	}, [key]);
	return (
		<AgentConfigPicker
			agents={AGENTS}
			agentId={DEV3_AGENT_ID}
			configId={draft.configId}
			onChange={({ configId }) => setDraft((current) => ({ ...current, configId }))}
			accountId={draft.accountId}
			onAccountChange={(next) => setDraft((current) => ({ ...current, accountId: next }))}
			thinkingLevel={thinkingLevel}
			onThinkingLevelChange={(level) => setDraft((current) => ({ ...current, thinkingLevel: level ?? null }))}
			idPrefix={idPrefix}
			showHarness={false}
			showMode={false}
			needsImages={needsImages}
			launching={busy}
		/>
	);
}
