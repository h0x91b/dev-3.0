import { useId, useState } from "react";
import type { WorkKind } from "../../shared/user-profile";
import WorkKinds from "../components/WorkKinds";
import { useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { showUserProfile, useLiveUserProfile } from "../user-profile-live";
import { errorText } from "./error-text";
import { StreamRow } from "./StreamRow";
import { TOUCH_TARGET } from "./touch-target";

/** Asked once, under the first result of somebody who came by the first start. Never in the way: no answer is needed. */
export function WorkQuestion() {
	const t = useT();
	const heading = useId();
	const due = useLiveUserProfile()?.askWork === true;
	const [picked, setPicked] = useState<WorkKind[]>([]);
	const [saving, setSaving] = useState(false);
	if (!due) return null;
	const answer = async (work: WorkKind[]) => {
		setSaving(true);
		try {
			showUserProfile(await api.request.editUserProfile({ edit: { type: "work", work } }));
			if (work.length) toast.success(t("workQuestion.saved"));
		} catch (error) {
			toast.error(errorText(t, error));
			setSaving(false);
		}
	};
	return (
		<StreamRow>
			<section className="dev3-ui card" aria-labelledby={heading} data-testid="work-question">
				<h4 id={heading} className="text-sm font-semibold text-fg text-balance">{t("workQuestion.title")}</h4>
				<p className="mt-0.5 mb-2.5 text-sm text-fg-2 text-pretty">{t("workQuestion.body")}</p>
				<WorkKinds value={picked} onChange={setPicked} labelledBy={heading} />
				<div className="mt-3 flex flex-wrap gap-2">
					<button type="button" disabled={saving || !picked.length} className={`${picked.length ? "primary " : ""}text-sm ${TOUCH_TARGET}`} onClick={() => void answer(picked)}>{t("workQuestion.save")}</button>
					<button type="button" disabled={saving} className={`ghost text-sm ${TOUCH_TARGET}`} onClick={() => void answer([])}>{t("workQuestion.notNow")}</button>
				</div>
			</section>
		</StreamRow>
	);
}
