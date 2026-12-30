import { useEffect, useRef, type ReactNode } from "react";
import type { HarnessMcpSecretField, HarnessMcpServerView } from "../../../shared/harness-mcp";
import { useT } from "../../i18n";
import { useFocusTrap } from "../../utils/useFocusTrap";
import { useEscapeClaim } from "../../hooks/useEscapeClaim";
import { mcpSourceLine, mcpSourcePath, mcpTargetLine } from "./harness-mcp-lines";

const PRESS = "transition-[color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]";

function Fact({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
	return (
		<div data-testid={testId}>
			<p className="text-fg-3 text-xs">{label}</p>
			<div className="text-fg-2 text-xs font-mono break-words">{children}</div>
		</div>
	);
}

function FieldList({ fields }: { fields: HarnessMcpSecretField[] }) {
	return (
		<ul className="space-y-0.5">
			{fields.map((field) => (
				<li key={field.name}>
					<span className="text-fg">{field.name}</span>
					{" = "}
					<span className="streamer-private">{field.shown}</span>
				</li>
			))}
		</ul>
	);
}

/**
 * The consent for one MCP server, bound to the definition it shows: what runs or where it connects, from which
 * source, with which variables. It runs unsandboxed, so Cancel holds the initial focus, as for extensions (D10).
 */
export default function HarnessMcpConsentModal({ server, baseEnv, chatOnly = false, onCancel, onConfirm }: {
	server: HarnessMcpServerView;
	baseEnv: string[];
	/** For one chat, not for all of them. */
	chatOnly?: boolean;
	onCancel: () => void;
	onConfirm: () => void;
}) {
	const t = useT();
	const sourcePath = mcpSourcePath(server);
	const trapRef = useFocusTrap<HTMLDivElement>();
	useEscapeClaim();
	const cancelRef = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		cancelRef.current?.focus();
	}, []);
	const masked = [...(server.args ?? []), ...(server.url ? [server.url] : []), ...(server.env ?? []), ...(server.headers ?? [])].some((value) => value.masked);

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
				aria-labelledby="harness-mcp-consent-title"
				aria-describedby="harness-mcp-consent-intro"
				tabIndex={-1}
				data-testid="harness-mcp-consent"
				onKeyDown={(e) => {
					if (e.key === "Escape") {
						e.stopPropagation();
						onCancel();
					}
				}}
				className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[32rem] max-w-full max-h-[calc(100vh-2rem)] overflow-y-auto p-6 space-y-4 outline-none"
			>
				<h2 id="harness-mcp-consent-title" className="text-fg text-lg font-semibold break-words">
					{t(chatOnly ? "harness.mcp.consent.titleChat" : "harness.mcp.consent.title", { name: server.name })}
				</h2>
				<div className="rounded-xl bg-elevated px-3.5 py-3 space-y-2.5">
					<Fact label={t("harness.mcp.consent.source")}>
						<span className="font-sans streamer-private">{mcpSourceLine(server, t)}{sourcePath && ` · ${sourcePath}`}</span>
					</Fact>
					{server.transport === "stdio" ? (
						<>
							<Fact label={t("harness.mcp.consent.runs")} testId="harness-mcp-consent-target">
								<span className="streamer-private">{mcpTargetLine(server)}</span>
							</Fact>
							<Fact label={t("harness.mcp.consent.folder")}>
								{server.cwd ? <span className="streamer-private">{server.cwd}</span> : <span className="font-sans">{t("harness.mcp.consent.home")}</span>}
							</Fact>
							<Fact label={t("harness.mcp.consent.env")} testId="harness-mcp-consent-env">
								<p className="font-sans">{t("harness.mcp.consent.envBase", { names: baseEnv.join(", ") })}</p>
								{(server.env?.length ?? 0) > 0 && <FieldList fields={server.env ?? []} />}
							</Fact>
						</>
					) : (
						<>
							<Fact label={t("harness.mcp.consent.url")} testId="harness-mcp-consent-target">
								<span className="streamer-private">{mcpTargetLine(server)}</span>
							</Fact>
							{(server.headers?.length ?? 0) > 0 && (
								<Fact label={t("harness.mcp.consent.headers")} testId="harness-mcp-consent-headers">
									<FieldList fields={server.headers ?? []} />
								</Fact>
							)}
						</>
					)}
					{masked && <p className="text-fg-3 text-xs">{t("harness.mcp.consent.masked")}</p>}
				</div>
				<p id="harness-mcp-consent-intro" className="rounded-xl bg-warning/10 px-3.5 py-2.5 text-warning-strong text-sm">
					{t(chatOnly ? "harness.mcp.consent.introChat" : "harness.mcp.consent.intro")}
				</p>
				<div className="flex flex-wrap justify-end gap-2 pt-1">
					<button
						ref={cancelRef}
						type="button"
						onClick={onCancel}
						data-testid="harness-mcp-consent-cancel"
						className={`px-4 py-2 text-sm rounded-lg text-fg-2 border border-edge hover:text-fg hover:bg-elevated-hover ${PRESS}`}
					>
						{t("harness.mcp.consent.cancel")}
					</button>
					<button
						type="button"
						onClick={onConfirm}
						data-testid="harness-mcp-consent-confirm"
						className={`px-4 py-2 text-sm font-medium rounded-lg bg-accent-fill text-white hover:bg-accent-fill-hover ${PRESS}`}
					>
						{t(chatOnly ? "contextPanel.act.load" : "harness.mcp.consent.confirm")}
					</button>
				</div>
			</div>
		</div>
	);
}
