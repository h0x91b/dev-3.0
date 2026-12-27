import { readAttentionReason } from "../shared/attention-reasons";
import type { TFunction } from "./i18n";

/** A badge's or notification's reason in the user's language, where dev3 wrote it; anything an agent wrote stays as it is. */
export function attentionText(t: TFunction, reason: string): string {
	const known = readAttentionReason(reason);
	if (!known) return reason;
	if (known.kind === "question") return t("harness.questionAnnounce", { question: known.question });
	return known.kind === "file" ? t("approvalFile.attention", { file: known.file }) : t("harness.approvalAnnounce", { call: known.call });
}
