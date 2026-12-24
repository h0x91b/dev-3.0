import type { AutomationBlock, AutomationRun } from "../../shared/types";
import type { useT } from "../i18n";

type T = ReturnType<typeof useT>;

/** Why a run did not start, as the end of a sentence. */
export function automationBlockReason(block: AutomationBlock, t: T, locale: string): string {
	switch (block.reason) {
		case "dev3-off": return t("automations.blockDev3Off");
		case "no-account": return t("automations.blockNoAccount");
		case "account-removed": return t("automations.blockAccountRemoved");
		case "signed-out": return t("automations.blockSignedOut");
		case "no-model": return t("automations.blockNoModel");
		case "limit": return block.until
			? t("automations.blockLimitUntil", { when: new Date(block.until).toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) })
			: t("automations.blockLimit");
		case "payment": return t("automations.blockPayment");
		case "auto": return block.detail ?? t("automations.blockAuto");
		case "earlier-waits": return t("automations.blockEarlierWaits");
	}
}

const OK = "text-success bg-success/10";
const BAD = "text-danger bg-danger/10";
const ATTENTION = "text-warning-strong bg-warning/10";
const NEUTRAL = "text-fg-3 bg-elevated";

/** `alert`: the automation's own row says it too, as it needs the user. */
export function automationRunChip(run: AutomationRun, t: T): { label: string; className: string; alert: boolean } {
	if (run.status === "failed" || run.outcome?.state === "failed") return { label: t("automations.runFailed"), className: BAD, alert: true };
	if (run.status === "blocked") return { label: t("automations.runBlocked"), className: ATTENTION, alert: true };
	if (run.status !== "created") return { label: t("automations.runMissed"), className: ATTENTION, alert: false };
	switch (run.outcome?.state) {
		case "waiting": return { label: t("automations.runWaiting"), className: ATTENTION, alert: true };
		case "working": return { label: t("automations.runWorking"), className: NEUTRAL, alert: false };
		case "stopped": return { label: t("automations.runStopped"), className: NEUTRAL, alert: false };
		default: return { label: t("automations.runCreated"), className: OK, alert: false };
	}
}

/** The line behind the chip: the error, the question, or why it did not start. */
export function automationRunDetail(run: AutomationRun, t: T, locale: string): string | null {
	if (run.block) {
		const reason = automationBlockReason(run.block, t, locale);
		return reason.charAt(0).toLocaleUpperCase(locale) + reason.slice(1);
	}
	if (run.outcome?.waitsFor === "payment") return t("automations.runWaitsPayment");
	return run.outcome?.detail ?? run.error ?? (run.outcome?.waitsFor === "approval" ? t("automations.runWaitsApproval") : null);
}
