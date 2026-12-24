// Warns, once per launch, that another packaged dev3 runs on the same data (macOS).
// The host keeps the notice until the first window pulls it; reading clears it.
import type { TFunction } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";

type Conflict = { pid: number; reason: "other-install" | "other-build" | "older-build"; version?: string };

/** One message for every conflict found, so several peers never stack several toasts. */
export function runningPeerMessage(t: TFunction, conflicts: Conflict[]): string | null {
	if (conflicts.length === 0) return null;
	if (conflicts.length > 1) return t("app.otherInstancesRunning", { pids: conflicts.map((c) => c.pid).join(", ") });
	const [{ pid, reason, version }] = conflicts;
	if (reason === "other-install") return t("app.otherInstallRunning", { pid: String(pid) });
	if (reason === "other-build" && version) return t("app.otherInstanceRunning", { pid: String(pid), version });
	return t("app.otherInstanceRunningOlder", { pid: String(pid) });
}

export async function maybeShowRunningPeerNotice(t: TFunction): Promise<void> {
	let conflicts: Conflict[] = [];
	try {
		conflicts = await api.request.consumeRunningPeerNotice({});
	} catch (err) {
		console.warn("[running-peer-notice] could not read the notice", err);
		return;
	}
	const message = runningPeerMessage(t, conflicts);
	// Sticky: the host only reports another packaged, non-guest app on the same data.
	if (message) toast.warning(message, { background: true, durationMs: Infinity });
}
