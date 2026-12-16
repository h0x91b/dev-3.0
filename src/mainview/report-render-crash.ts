import { recordDiagnostic } from "./diagnostics";
import { api } from "./rpc";

/** A render crash of dev3's own code: into the diagnostics store, and best-effort into the backend log. */
export function reportRenderCrash(error: Error, componentStack: string | null, description: string): void {
	recordDiagnostic({
		kind: "react",
		level: "error",
		message: error.message || String(error),
		detail: [error.stack, componentStack].filter(Boolean).join("\n\n") || undefined,
		source: "react-render",
	});
	// Works in desktop; no-op/timeout-safe in remote.
	try {
		api.request.logRendererError({ description, source: "error" }).catch(() => {});
	} catch {
		/* api may be unavailable — the in-UI diagnostics already captured it */
	}
}
