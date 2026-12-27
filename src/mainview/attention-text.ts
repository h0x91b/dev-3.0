import { type AttentionWords, sayAttention } from "../shared/attention-reasons";
import { ALL_STATUSES, formatStatus, type TaskStatus } from "../shared/types";
import { currentLocale, statusKey, type TFunction } from "./i18n";

/** dev3's own reasons in the user's language, with their placeholders still in: the host fills them for a system notification. */
export function attentionWords(t: TFunction): AttentionWords {
	return {
		question: t("harness.questionAnnounce", { question: "{question}" }),
		approval: t("harness.approvalAnnounce", { call: "{call}" }),
		file: t("approvalFile.attention", { file: "{file}" }),
		statuses: Object.fromEntries(ALL_STATUSES.map((status) => [status, currentLocale() === "en" ? formatStatus(status) : t(statusKey(status))])) as Record<TaskStatus, string>,
	};
}

/** A badge's or notification's reason in the user's language, where dev3 wrote it; anything an agent wrote stays as it is. */
export const attentionText = (t: TFunction, reason: string): string => sayAttention(reason, attentionWords(t));
