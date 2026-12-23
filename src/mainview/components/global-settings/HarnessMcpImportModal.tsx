import { useEffect, useId, useState } from "react";
import type { HarnessMcpImportListing } from "../../../shared/harness-mcp";
import { useT } from "../../i18n";
import { api } from "../../rpc";
import { useFocusTrap } from "../../utils/useFocusTrap";
import { useEscapeClaim } from "../../hooks/useEscapeClaim";
import { MCP_IMPORT_APP_NAMES, mcpTargetLine } from "./harness-mcp-lines";

const PRESS = "transition-[color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]";

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/**
 * Import from other MCP clients' user settings: the host only reads those files, nothing runs or connects,
 * and every imported server lands off until its own consent.
 */
export default function HarnessMcpImportModal({ onCancel, onImported }: { onCancel: () => void; onImported: (count: number) => void }) {
	const t = useT();
	const ids = useId();
	const trapRef = useFocusTrap<HTMLDivElement>();
	useEscapeClaim();
	const [listing, setListing] = useState<HarnessMcpImportListing | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [picked, setPicked] = useState<Set<string>>(new Set());
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		let live = true;
		api.request.listHarnessMcpImports().then(
			(next) => live && setListing(next),
			(err) => live && setError(t("harness.mcp.import.failed", { error: errorText(err) })),
		);
		return () => {
			live = false;
		};
	}, [t]);

	const toggle = (key: string) => setPicked((prev) => {
		const next = new Set(prev);
		if (!next.delete(key)) next.add(key);
		return next;
	});

	const submit = async () => {
		setSaving(true);
		setError(null);
		try {
			const added = await api.request.importHarnessMcpServers({ keys: [...picked] });
			onImported(added.length);
		} catch (err) {
			setError(t("harness.mcp.import.failed", { error: errorText(err) }));
			setSaving(false);
		}
	};

	const groups = new Map<string, NonNullable<typeof listing>["candidates"]>();
	for (const candidate of listing?.candidates ?? []) {
		const list = groups.get(candidate.path) ?? [];
		list.push(candidate);
		groups.set(candidate.path, list);
	}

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
				aria-labelledby={`${ids}-title`}
				aria-describedby={`${ids}-intro`}
				tabIndex={-1}
				data-testid="harness-mcp-import-dialog"
				onKeyDown={(e) => {
					if (e.key === "Escape") {
						e.stopPropagation();
						onCancel();
					}
				}}
				className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[36rem] max-w-full max-h-[calc(100vh-2rem)] overflow-y-auto p-6 space-y-4 outline-none"
			>
				<h2 id={`${ids}-title`} className="text-fg text-lg font-semibold">{t("harness.mcp.import.title")}</h2>
				<p id={`${ids}-intro`} className="text-fg-2 text-sm">{t("harness.mcp.import.intro")}</p>
				{!listing && !error && <p className="text-fg-3 text-sm" role="status">{t("harness.mcp.import.loading")}</p>}
				{listing && listing.candidates.length === 0 && <p className="text-fg-3 text-sm" data-testid="harness-mcp-import-none">{t("harness.mcp.import.none")}</p>}
				{[...groups].map(([path, candidates]) => (
					<fieldset key={path} className="space-y-1.5">
						<legend className="text-fg text-sm font-semibold">
							{MCP_IMPORT_APP_NAMES[candidates[0].app]}
							<span className="ml-2 text-fg-3 text-xs font-normal font-mono streamer-private">{path}</span>
						</legend>
						<ul className="divide-y divide-edge/50 rounded-xl border border-edge">
							{candidates.map((candidate) => {
								const inputId = `${ids}-${candidate.key}`;
								return (
									<li key={candidate.key} className="flex items-start gap-3 px-3.5 py-2" data-testid={`harness-mcp-import-${candidate.key}`}>
										<input
											id={inputId}
											type="checkbox"
											className="mt-1 h-4 w-4 rounded accent-accent"
											disabled={!!candidate.unsupported || saving}
											checked={picked.has(candidate.key)}
											onChange={() => toggle(candidate.key)}
										/>
										<label htmlFor={inputId} className="min-w-0 flex-1 space-y-0.5">
											<span className="block text-fg text-sm font-medium break-words">{candidate.name}</span>
											<span className="block text-fg-2 text-xs font-mono break-words streamer-private">{mcpTargetLine(candidate.view)}</span>
											{candidate.unsupported ? (
												<span className="block text-fg-3 text-xs">{t("harness.mcp.import.unsupported", { reason: candidate.unsupported })}</span>
											) : candidate.clash ? (
												<span className="block text-warning-strong text-xs">{t("harness.mcp.import.addedAs", { name: candidate.suggestedName })}</span>
											) : null}
										</label>
									</li>
								);
							})}
						</ul>
					</fieldset>
				))}
				{(listing?.unreadable ?? []).map((entry) => (
					<p key={entry.path} className="text-fg-3 text-xs break-words">
						<span className="streamer-private">{t("harness.mcp.import.unreadable", { path: entry.path, reason: entry.reason })}</span>
					</p>
				))}
				{error && <p role="alert" className="text-danger text-sm break-words">{error}</p>}
				<div className="flex flex-wrap justify-end gap-2 pt-1">
					<button type="button" onClick={onCancel} className={`px-4 py-2 text-sm rounded-lg text-fg-2 border border-edge hover:text-fg hover:bg-elevated-hover ${PRESS}`}>
						{t("harness.mcp.form.cancel")}
					</button>
					<button
						type="button"
						disabled={picked.size === 0 || saving}
						onClick={() => void submit()}
						data-testid="harness-mcp-import-confirm"
						className={`px-4 py-2 text-sm font-medium rounded-lg bg-accent-fill text-white hover:bg-accent-fill-hover disabled:opacity-50 ${PRESS}`}
					>
						{picked.size === 0 ? t("harness.mcp.import.nothingPicked") : t.plural("harness.mcp.import.confirm", picked.size)}
					</button>
				</div>
			</div>
		</div>
	);
}
