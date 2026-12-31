import type { MemoryConsumer, MemoryPressureRelief } from "../../shared/auto-hibernate";
import type { TFunction } from "../i18n";
import { toast } from "../toast";
import { formatBytes } from "./formatBytes";

/** The verdict names sizes and maybe another program, half a minute after the click that asked for it. */
const VERDICT_TOAST_MS = 15_000;

/** Says plainly when hibernating cannot help. Only `fseventsd` has a known way out: a restart. */
export function mainConsumerNote({ name, bytes }: MemoryConsumer, t: TFunction): string {
	return name === "fseventsd"
		? t("memorySuggestion.mainConsumerFsevents", { size: formatBytes(bytes) })
		: t("memorySuggestion.mainConsumer", { name, size: formatBytes(bytes) });
}

const VERDICT = { normal: "memorySuggestion.nowNormal", warn: "memorySuggestion.nowWarn", critical: "memorySuggestion.nowCritical" } as const;

function reliefMessage(relief: MemoryPressureRelief, t: TFunction): string {
	if (relief.phase === "hibernated") {
		return [
			...(relief.count ? [t.plural("memorySuggestion.hibernated", relief.count)] : []),
			...(relief.skipped ? [t.plural("memorySuggestion.skipped", relief.skipped)] : []),
		].join(" ");
	}
	return [
		t("memorySuggestion.freed", { size: formatBytes(relief.freedBytes) }),
		t(VERDICT[relief.level]),
		...(relief.mainConsumer ? [mainConsumerNote(relief.mainConsumer, t)] : []),
	].join(" ");
}

export function showRelief(relief: MemoryPressureRelief, t: TFunction): void {
	const text = reliefMessage(relief, t);
	if (relief.phase === "hibernated") toast.info(text);
	else if (relief.level === "normal") toast.success(text, { background: true, durationMs: VERDICT_TOAST_MS });
	else toast.warning(text, { background: true, durationMs: VERDICT_TOAST_MS });
}
