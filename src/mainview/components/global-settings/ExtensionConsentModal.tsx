import { Fragment, useEffect, useRef } from "react";
import { contributesToHarness, type ExtensionManifest, type ExtensionSourceKind } from "../../../shared/extensions";
import { useT, type TranslationKey } from "../../i18n";
import { useFocusTrap } from "../../utils/useFocusTrap";
import { useEscapeClaim } from "../../hooks/useEscapeClaim";

export interface ExtensionConsentRequest {
	manifest: ExtensionManifest;
	/** What was picked or dropped; absent for an extension already sitting in `~/.dev3.0/extensions`. */
	sourcePath?: string;
	sourceKind?: ExtensionSourceKind;
	compatible: boolean;
	apiVersion: string;
	/** "install" copies a picked folder in; "trust" approves one that is already there. */
	mode: "install" | "trust";
	/** A trust for an extension the user switched off: it stays off, so the button must not say "enable". */
	keepsOff?: boolean;
}

const SOURCE_LABELS: Record<ExtensionSourceKind, TranslationKey> = {
	folder: "extensions.consent.folder",
	zip: "extensions.consent.zip",
	droppedFolder: "extensions.consent.droppedFolder",
	droppedZip: "extensions.consent.droppedZip",
};

const PRESS = "transition-[color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]";

/** Lets a long path wrap after a slash instead of mid-segment. */
function breakablePath(path: string) {
	return path.split("/").map((part, i) => (
		<Fragment key={i}>{i > 0 && <>/<wbr /></>}{part}</Fragment>
	));
}

/**
 * The one-time consent for third-party code (D10). Extensions run unsandboxed, so
 * the risk is spelled out in a warning callout and Cancel holds the initial focus:
 * the dialog must not be answerable on muscle memory.
 */
export default function ExtensionConsentModal({
	request,
	onCancel,
	onConfirm,
}: {
	request: ExtensionConsentRequest;
	onCancel: () => void;
	onConfirm: () => void;
}) {
	const t = useT();
	const trapRef = useFocusTrap<HTMLDivElement>();
	useEscapeClaim();
	const cancelRef = useRef<HTMLButtonElement>(null);
	const { manifest } = request;

	useEffect(() => {
		cancelRef.current?.focus();
	}, []);

	return (
		<div
			className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 glass-scrim p-4"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onCancel();
			}}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				data-confirm-panel
				aria-labelledby="extension-consent-title"
				aria-describedby="extension-consent-intro"
				tabIndex={-1}
				data-testid="extension-consent"
				onKeyDown={(e) => {
					if (e.key === "Escape") {
						e.stopPropagation();
						onCancel();
					}
				}}
				className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[30rem] max-w-full max-h-[calc(100vh-2rem)] overflow-y-auto p-6 space-y-4 outline-none"
			>
				<h2 id="extension-consent-title" className="text-fg text-lg font-semibold">
					{t("extensions.consent.title")}
				</h2>
				<div className="rounded-xl bg-elevated px-3.5 py-3 space-y-1">
					<p className="text-fg text-sm font-semibold break-words">{manifest.name}</p>
					<p className="text-fg-3 text-xs break-words">
						{t("extensions.byPublisher", { publisher: manifest.publisher, version: manifest.version })}
					</p>
					{manifest.contributes.boardViews.length > 0 && (
						<p className="text-fg-3 text-xs break-words">
							{t("extensions.consent.views", { views: manifest.contributes.boardViews.map((v) => v.label).join(", ") })}
						</p>
					)}
					{(manifest.contributes.commands?.length ?? 0) > 0 && (
						<p className="text-fg-3 text-xs break-words">
							{t.plural("extensions.consent.commands", manifest.contributes.commands!.length)}
						</p>
					)}
					{contributesToHarness(manifest) && (
						<p className="text-fg-3 text-xs break-words" data-testid="extension-consent-harness">
							{t("extensions.consent.harness")}
						</p>
					)}
					{manifest.agent && (
						<p className="text-fg-3 text-xs break-words" data-testid="extension-consent-agent">
							{t("extensions.consent.agent")}
						</p>
					)}
					{request.sourcePath && (
						<div className="pt-1.5">
							<p className="text-fg-3 text-xs">{t(SOURCE_LABELS[request.sourceKind ?? "folder"])}</p>
							<p className="text-fg-2 text-xs font-mono break-words">
								<span className="streamer-private">{breakablePath(request.sourcePath)}</span>
							</p>
						</div>
					)}
				</div>
				<p id="extension-consent-intro" className="rounded-xl bg-warning/10 px-3.5 py-2.5 text-warning-strong text-sm">
					{t("extensions.consent.intro", { name: manifest.name, publisher: manifest.publisher })}
				</p>
				{/* What the UI bundle can do: an agent-only extension has none (2593 N3). */}
				{manifest.main && (
					<div data-testid="extension-consent-ui-risks">
						<p className="text-fg text-sm font-semibold mb-1.5">{t("extensions.consent.canTitle")}</p>
						<ul className="list-disc pl-5 space-y-1 text-fg-2 text-sm">
							<li>{t("extensions.consent.canRead")}</li>
							<li>{t("extensions.consent.canAct")}</li>
							<li>{t("extensions.consent.canRun")}</li>
						</ul>
					</div>
				)}
				{manifest.agent && (
					<div data-testid="extension-consent-agent-risks">
						<p className="text-fg text-sm font-semibold mb-1.5">{t(manifest.main ? "extensions.consent.agentTitle" : "extensions.consent.agentOnlyTitle")}</p>
						<ul className="list-disc pl-5 space-y-1 text-fg-2 text-sm">
							<li>{t("extensions.consent.agentRuns")}</li>
							<li>{t("extensions.consent.agentReads")}</li>
							<li>{t("extensions.consent.agentActs")}</li>
							<li>{t("extensions.consent.agentSteers")}</li>
						</ul>
					</div>
				)}
				{!request.compatible && (
					<p className="text-warning-strong text-sm" role="note">
						{t("extensions.consent.incompatible", { range: manifest.engines.dev3, version: request.apiVersion })}
					</p>
				)}
				<div className="flex flex-wrap justify-end gap-2 pt-1">
					<button
						ref={cancelRef}
						type="button"
						onClick={onCancel}
						data-testid="extension-consent-cancel"
						className={`px-4 py-2 text-sm rounded-lg text-fg-2 border border-edge hover:text-fg hover:bg-elevated-hover ${PRESS}`}
					>
						{t("extensions.consent.cancel")}
					</button>
					<button
						type="button"
						onClick={onConfirm}
						data-testid="extension-consent-confirm"
						className={`px-4 py-2 text-sm font-medium rounded-lg bg-accent-fill text-white hover:bg-accent-fill-hover ${PRESS}`}
					>
						{t(request.mode === "install" ? "extensions.consent.confirm" : request.keepsOff ? "extensions.consent.confirmTrustKeepOff" : "extensions.consent.confirmTrust")}
					</button>
				</div>
			</div>
		</div>
	);
}
