import { useId, useState } from "react";
import { KIND_INSTRUCTIONS_MAX, normalizeInstructions } from "../../shared/harness-subagent-kinds";
import { type HarnessSubagentRole, ROLE_PROMPTS } from "../../shared/harness-subagent-roles";
import { useT } from "../i18n";
import { api } from "../rpc";
import { ROLE_BUTTON } from "./role-buttons";
import { ROLE_NAME } from "./subagent-roles";

export function RoleInstructionsField({ role, saved }: { role: HarnessSubagentRole; saved: string }) {
	const t = useT();
	const id = useId();
	const [draft, setDraft] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const value = draft ?? saved;
	const text = normalizeInstructions(value);
	const tooLong = text.length > KIND_INSTRUCTIONS_MAX;
	const save = async () => {
		setSaving(true);
		setError("");
		try {
			await api.request.setHarnessSubagentInstructions({ role, text });
			setDraft(null);
		} catch (err) {
			setError(t("subagentRoles.saveFailed", { error: String((err as Error)?.message ?? err) }));
		} finally {
			setSaving(false);
		}
	};
	return (
		<details className="min-w-0 text-sm text-fg-2">
			<summary className="w-fit cursor-pointer rounded py-1 hover:text-fg max-sm:py-3">
				{t(saved ? "subagentRoles.customized" : "subagentKinds.instructions")}<span className="sr-only"> · {t(ROLE_NAME[role])}</span>
			</summary>
			<p className="mt-2 font-medium text-fg">{t("subagentRoles.builtInInstructions")}</p>
			<p lang="en" className="mt-1 whitespace-pre-line text-sm leading-relaxed">{ROLE_PROMPTS[role]}</p>
			<label htmlFor={id} className="mb-1 mt-3 block font-medium text-fg">{t("subagentRoles.yourInstructions")}<span className="sr-only"> · {t(ROLE_NAME[role])}</span></label>
			<textarea id={id} rows={3} value={value} readOnly={saving} onChange={(event) => setDraft(event.target.value)} aria-invalid={tooLong} aria-describedby={`${id}-hint`}
				className="w-full resize-y rounded-lg border border-edge bg-raised px-2.5 py-1.5 text-fg focus:border-accent/60 focus:ring-2 focus:ring-accent/20" />
			<div className="mt-1 flex flex-wrap items-center justify-between gap-2">
				<span id={`${id}-hint`} className="text-xs tabular-nums">{text.length} / {KIND_INSTRUCTIONS_MAX}</span>
				<button type="button" className={ROLE_BUTTON} disabled={saving || tooLong || text === saved} onClick={() => void save()}>{t("subagentKinds.save")}</button>
			</div>
			{(tooLong || error) && <p role="alert" className="text-xs text-danger">{tooLong ? t("subagentKinds.long", { max: String(KIND_INSTRUCTIONS_MAX) }) : error}</p>}
		</details>
	);
}
