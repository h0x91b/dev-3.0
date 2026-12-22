import { api } from "./rpc";
import { setHostOptionProbe } from "./host-option-poll";
import { setHeldKeyLog } from "./user-input-activity";

/** Connects the page's modifier-hold tracking to the host: the Option probe and the `[held-key]` log lines. */
export function startHostModifierBridge(): void {
	setHostOptionProbe(() => api.request.isOptionKeyDown({}));
	setHeldKeyLog((message, extra) => {
		try {
			void api.request.logRendererDiagnostic({ level: "info", tag: "held-key", message, extra })?.catch(() => {});
		} catch {
			/* diagnostics only */
		}
	});
}
