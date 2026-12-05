// Warns, once per launch, that another dev3 build runs on the same data (macOS).
// The host keeps the notice until the first window pulls it; reading clears it.
import type { TFunction } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";

export async function maybeShowRunningPeerNotice(t: TFunction): Promise<void> {
	let conflicts: Array<{ pid: number; build?: string }> = [];
	try {
		conflicts = await api.request.consumeRunningPeerNotice({});
	} catch (err) {
		console.warn("[running-peer-notice] could not read the notice", err);
		return;
	}
	for (const conflict of conflicts) {
		const message = conflict.build
			? t("app.otherInstanceRunning", { pid: String(conflict.pid), build: conflict.build })
			: t("app.otherInstanceRunningOlder", { pid: String(conflict.pid) });
		toast.warning(message, { durationMs: Infinity });
	}
}
