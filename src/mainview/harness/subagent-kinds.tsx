import { useEffect, useState } from "react";
import { KIND_ACCESS_ROLE, KIND_INSTRUCTIONS_MAX, KIND_NAME_MAX, KIND_NAME_MIN, KIND_WHEN_MAX, type KindField, type KindProblemCode, type KindSaved, MAX_SUBAGENT_KINDS, type SubagentKindAccess, type SubagentKindList, type SubagentKindProposal } from "../../shared/harness-subagent-kinds";
import type { HarnessSubagentRole } from "../../shared/harness-subagent-roles";
import type { TFunction, TranslationKey } from "../i18n";
import { api } from "../rpc";
import { ROLE_NAME } from "./subagent-roles";

export const ACCESS_NAME: Record<SubagentKindAccess, TranslationKey> = { read: "subagentKinds.read", images: "subagentKinds.images", write: "subagentKinds.write" };
export const ACCESS_DESCRIPTION: Record<SubagentKindAccess, TranslationKey> = { read: "subagentKinds.readDesc", images: "subagentKinds.imagesDesc", write: "subagentKinds.writeDesc" };
/** What a child of each role may do, in the words of the form. */
export const ROLE_ACCESS: Record<Exclude<HarnessSubagentRole, "reviewer">, SubagentKindAccess> = { scout: "read", vision: "images", worker: "write" };
export const KINDS_FILE_SHOWN = "~/.dev3.0/harness-subagent-kinds.json";

const KINDS_EVENT = "rpc:harnessSubagentKindsChanged";
const PROPOSALS_EVENT = "rpc:harnessSubagentKindProposalsChanged";

/** "Same as Scout", with that role's model once it is known. */
export function sameAsRole(t: TFunction, access: SubagentKindAccess, model?: string): string {
	const role = t(ROLE_NAME[KIND_ACCESS_ROLE[access]]);
	return model ? t("subagentKinds.sameAsModel", { role, model }) : t("subagentKinds.sameAs", { role });
}

const FIELD_MAX: Partial<Record<KindField, number>> = { name: KIND_NAME_MAX, when: KIND_WHEN_MAX, instructions: KIND_INSTRUCTIONS_MAX };

/** What is wrong with a field and what to do about it. */
export function kindProblemText(t: TFunction, field: KindField, code: KindProblemCode, name: string): string {
	switch (code) {
		case "required": return t("subagentKinds.required");
		case "short": return t("subagentKinds.short", { min: String(KIND_NAME_MIN) });
		case "long": return t("subagentKinds.long", { max: String(FIELD_MAX[field] ?? "") });
		case "characters": return t(field === "name" ? "subagentKinds.nameCharacters" : "subagentKinds.hidden");
		case "built-in": return t("subagentKinds.builtIn", { name });
		case "taken": return t("subagentKinds.taken", { name });
		case "model-name": return t("subagentKinds.modelName", { name });
		case "invalid": return t("subagentKinds.invalid");
	}
}

/** Why the whole form was not saved; null when single fields say it. */
export function kindRefusalText(t: TFunction, saved: Exclude<KindSaved, { ok: true }>): string | null {
	switch (saved.reason) {
		case "problems": return null;
		case "damaged": return t("subagentKinds.damaged", { file: KINDS_FILE_SHOWN });
		case "full": return t("subagentKinds.full", { max: String(MAX_SUBAGENT_KINDS) });
		case "gone": return t("subagentKinds.gone");
		case "changed": return t("subagentKinds.changed");
	}
}

/** The user's own subagents, kept current; null until read, "failed" when the read failed. */
export function useSubagentKinds(): { list: SubagentKindList | "failed" | null; reload: () => void } {
	const [list, setList] = useState<SubagentKindList | "failed" | null>(null);
	const [round, setRound] = useState(0);
	useEffect(() => {
		let live = true;
		Promise.resolve()
			.then(() => api.request.getHarnessSubagentKinds())
			.then((next) => live && setList(next), () => live && setList("failed"));
		return () => {
			live = false;
		};
	}, [round]);
	const reload = () => setRound((current) => current + 1);
	useEffect(() => {
		const onChange = () => setRound((current) => current + 1);
		window.addEventListener(KINDS_EVENT, onChange);
		return () => window.removeEventListener(KINDS_EVENT, onChange);
	}, []);
	return { list, reload };
}

export interface KindProject {
	id: string;
	name: string;
}

/** The projects a subagent may be limited to; none while they load or when they cannot be read, so every project stays the choice. */
export function useKindProjects(): KindProject[] {
	const [projects, setProjects] = useState<KindProject[]>([]);
	useEffect(() => {
		let live = true;
		Promise.resolve()
			.then(() => api.request.getProjects())
			.then((next) => live && setProjects((next ?? []).filter((project) => !project.deleted).map(({ id, name }) => ({ id, name }))), () => {});
		return () => {
			live = false;
		};
	}, []);
	return projects;
}

/** The subagents this chat's agent wrote that wait for the user. */
export function useKindProposals(projectId: string, taskId: string): SubagentKindProposal[] {
	const [proposals, setProposals] = useState<SubagentKindProposal[]>([]);
	useEffect(() => {
		let live = true;
		// A push that arrives while the first read is on its way is the newer word.
		let pushed = false;
		setProposals([]);
		Promise.resolve()
			.then(() => api.request.getHarnessSubagentKindProposals({ projectId, taskId }))
			.then((next) => live && !pushed && setProposals(next ?? []), () => {});
		const onChange = (event: Event) => {
			const detail = (event as CustomEvent<{ taskId: string; proposals: SubagentKindProposal[] }>).detail;
			if (detail.taskId !== taskId) return;
			pushed = true;
			setProposals(detail.proposals);
		};
		window.addEventListener(PROPOSALS_EVENT, onChange);
		return () => {
			live = false;
			window.removeEventListener(PROPOSALS_EVENT, onChange);
		};
	}, [projectId, taskId]);
	return proposals;
}
