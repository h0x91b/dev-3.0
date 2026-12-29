import { type ReactNode, useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { EXTENSION_API_VERSION, EXTENSION_CHANGED_ERROR, type ExtensionInspection, type ExtensionSource } from "../../../shared/extensions";
import { useT } from "../../i18n";
import { clearExtensionFailure } from "../../plugins/runtime";
import { api } from "../../rpc";
import { toast, type ToastOrigin } from "../../toast";
import ExtensionConsentModal from "./ExtensionConsentModal";

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export interface ExtensionInstallRequest {
	/** Reads the source without running it. A throw is shown as "not an extension". */
	inspect: () => Promise<ExtensionInspection>;
	/** What to install; left out, the path the inspection names. A drop has content and a name, not a path. */
	source?: ExtensionSource;
	/** The dialog also for code that is trusted already; Settings skips it there. */
	alwaysAsk?: boolean;
}

/**
 * The one way an extension gets installed: inspect, the consent dialog, then an install bound to the inspected hash.
 * Settings and a chat's install card both call `start` and render `dialog`.
 */
export function useExtensionInstall({ origin, onSettled }: { origin: ToastOrigin; onSettled: () => Promise<unknown> }): {
	start: (request: ExtensionInstallRequest) => Promise<void>;
	busy: boolean;
	dialog: ReactNode;
} {
	const t = useT();
	const [busy, setBusy] = useState(false);
	const [asked, setAsked] = useState<{ inspection: ExtensionInspection; source: ExtensionSource } | null>(null);

	const install = useCallback(async ({ manifest, codeHash }: ExtensionInspection, source: ExtensionSource, consent: boolean) => {
		setBusy(true);
		try {
			clearExtensionFailure(manifest.id);
			const installed = await api.request.installExtension({ ...source, consent, codeHash });
			toast.success(t("extensions.installed", { name: installed.manifest?.name ?? installed.id }), origin);
		} catch (err) {
			const text = errorText(err);
			toast.error(text.includes(EXTENSION_CHANGED_ERROR) ? t("extensions.changedWhileReviewing") : t("extensions.actionFailed", { error: text }), origin);
		} finally {
			setBusy(false);
			await onSettled();
		}
	}, [onSettled, origin, t]);

	const start = useCallback(async ({ inspect, source: given, alwaysAsk }: ExtensionInstallRequest) => {
		let inspection: ExtensionInspection;
		try {
			inspection = await inspect();
		} catch (err) {
			toast.error(t("extensions.inspectFailed", { error: errorText(err) }), origin);
			return;
		}
		const source = given ?? { path: inspection.sourcePath };
		// Consent unless this exact code is already trusted: any change asks again.
		if (inspection.alreadyTrusted && !alwaysAsk) await install(inspection, source, false);
		else setAsked({ inspection, source });
	}, [install, origin, t]);

	const dialog = asked && createPortal(
		<ExtensionConsentModal
			request={{ manifest: asked.inspection.manifest, sourcePath: asked.inspection.sourcePath, sourceKind: asked.inspection.sourceKind, compatible: asked.inspection.compatible, apiVersion: EXTENSION_API_VERSION, mode: "install" }}
			onCancel={() => setAsked(null)}
			onConfirm={() => {
				setAsked(null);
				void install(asked.inspection, asked.source, true);
			}}
		/>,
		document.body,
	);
	return { start, busy, dialog };
}
