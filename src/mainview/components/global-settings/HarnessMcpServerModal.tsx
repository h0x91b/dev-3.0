import { useId, useRef, useState, useEffect, type ReactNode } from "react";
import type { HarnessMcpArgInput, HarnessMcpFieldInput, HarnessMcpSecretField, HarnessMcpServerInput, HarnessMcpServerView, HarnessMcpShown, HarnessMcpTransport } from "../../../shared/harness-mcp";
import { useT } from "../../i18n";
import { api } from "../../rpc";
import { useFocusTrap } from "../../utils/useFocusTrap";
import { useEscapeClaim } from "../../hooks/useEscapeClaim";
import { handleRadioGroupKeys } from "../../utils/radioGroupKeys";

const PRESS = "transition-[color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]";
const INPUT = "w-full min-w-0 px-2.5 py-1.5 bg-raised border border-edge rounded-lg text-fg text-sm outline-none focus:border-accent/40 transition-colors";
const MONO = `${INPUT} font-mono`;
const TRANSPORTS: readonly HarnessMcpTransport[] = ["stdio", "http"];

interface FieldRow {
	id: number;
	name: string;
	value: string;
	/** The stored value is kept while `value` stays empty; this is its mask, for the hint. */
	kept?: string;
}

let nextRowId = 1;
const row = (name = "", value = "", kept?: string): FieldRow => ({ id: nextRowId++, name, value, ...(kept ? { kept } : {}) });

function rowsOf(fields: HarnessMcpSecretField[] | undefined): FieldRow[] {
	return (fields ?? []).map((field) => (field.masked ? row(field.name, "", field.shown) : row(field.name, field.shown)));
}

function fieldInputs(rows: FieldRow[]): HarnessMcpFieldInput[] {
	return rows
		.filter((entry) => entry.name.trim())
		.map((entry) => (entry.kept && entry.value === "" ? { name: entry.name.trim(), keep: true as const } : { name: entry.name.trim(), value: entry.value }));
}

/** A line still showing a stored argument's mask keeps that argument; the form never had its value. */
export function argInputs(text: string, shown: readonly HarnessMcpShown[] | undefined): HarnessMcpArgInput[] {
	const used = new Set<number>();
	return text.split("\n").filter((line) => line.trim() !== "").map((line) => {
		const index = (shown ?? []).findIndex((arg, i) => arg.masked && !used.has(i) && arg.text === line);
		if (index < 0) return line;
		used.add(index);
		return { keep: index };
	});
}

function Field({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor?: string; children: ReactNode }) {
	return (
		<div className="space-y-1">
			<label htmlFor={htmlFor} className="block text-fg text-sm font-medium">{label}</label>
			{children}
			{hint && <p className="text-fg-3 text-xs">{hint}</p>}
		</div>
	);
}

function FieldRows({ rows, onChange, label, hint }: { rows: FieldRow[]; onChange: (rows: FieldRow[]) => void; label: string; hint: string }) {
	const t = useT();
	const update = (id: number, patch: Partial<FieldRow>) => onChange(rows.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));
	return (
		<fieldset className="space-y-1.5">
			<legend className="text-fg text-sm font-medium">{label}</legend>
			{rows.map((entry) => (
				<div key={entry.id} className="space-y-0.5">
					<div className="flex items-center gap-1.5">
						<input
							aria-label={t("harness.mcp.form.fieldName")}
							placeholder={t("harness.mcp.form.fieldName")}
							value={entry.name}
							onChange={(e) => update(entry.id, { name: e.target.value })}
							className={`${MONO} basis-2/5`}
							spellCheck={false}
						/>
						<input
							aria-label={t("harness.mcp.form.fieldValue")}
							placeholder={entry.kept ?? t("harness.mcp.form.fieldValue")}
							value={entry.value}
							onChange={(e) => update(entry.id, { value: e.target.value })}
							className={`${MONO} basis-3/5 streamer-private`}
							spellCheck={false}
							autoComplete="off"
						/>
						<button
							type="button"
							aria-label={t("harness.mcp.form.removeField", { name: entry.name || t("harness.mcp.form.fieldName") })}
							onClick={() => onChange(rows.filter((other) => other.id !== entry.id))}
							className={`shrink-0 px-2 py-1 text-sm rounded-lg text-fg-3 hover:text-danger hover:bg-danger/10 ${PRESS}`}
						>
							×
						</button>
					</div>
					{entry.kept && entry.value === "" && <p className="text-fg-3 text-xs">{t("harness.mcp.form.keepValue", { shown: entry.kept })}</p>}
				</div>
			))}
			<button type="button" onClick={() => onChange([...rows, row()])} className={`px-2.5 py-1 text-xs rounded-lg border border-edge text-fg-2 hover:text-fg hover:bg-raised-hover ${PRESS}`}>
				{t("harness.mcp.form.addField")}
			</button>
			<p className="text-fg-3 text-xs">{hint}</p>
		</fieldset>
	);
}

/** Add or edit one MCP server. Stored secrets never come back: an untouched masked value is kept by reference. */
export default function HarnessMcpServerModal({ server, baseEnv, onCancel, onSaved }: {
	server: HarnessMcpServerView | null;
	baseEnv: string[];
	onCancel: () => void;
	onSaved: (saved: HarnessMcpServerView, isNew: boolean) => void;
}) {
	const t = useT();
	const ids = useId();
	const trapRef = useFocusTrap<HTMLDivElement>();
	useEscapeClaim();
	const nameRef = useRef<HTMLInputElement>(null);
	const [name, setName] = useState(server?.name ?? "");
	const [transport, setTransport] = useState<HarnessMcpTransport>(server?.transport ?? "stdio");
	const [command, setCommand] = useState(server?.command ?? "");
	const [args, setArgs] = useState((server?.args ?? []).map((arg) => arg.text).join("\n"));
	const [cwd, setCwd] = useState(server?.cwd ?? "");
	const [env, setEnv] = useState<FieldRow[]>(() => rowsOf(server?.env));
	const [url, setUrl] = useState(server?.url?.text ?? "");
	const [headers, setHeaders] = useState<FieldRow[]>(() => rowsOf(server?.headers));
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		nameRef.current?.focus();
	}, []);

	const submit = async () => {
		const base = { name: name.trim(), ...(server?.description ? { description: server.description } : {}) };
		const input: HarnessMcpServerInput = transport === "stdio"
			? { ...base, transport, command: command.trim(), args: argInputs(args, server?.args), cwd: cwd.trim() || undefined, env: fieldInputs(env) }
			: { ...base, transport, url: server?.url?.masked && url === server.url.text ? { keep: true } : url.trim(), headers: fieldInputs(headers) };
		setSaving(true);
		setError(null);
		try {
			const saved = await api.request.saveHarnessMcpServer({ server: input, ...(server ? { previousName: server.name } : {}) });
			onSaved(saved, !server);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	};

	const title = server ? t("harness.mcp.form.editTitle", { name: server.name }) : t("harness.mcp.form.addTitle");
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
				tabIndex={-1}
				data-testid="harness-mcp-form"
				onKeyDown={(e) => {
					if (e.key === "Escape") {
						e.stopPropagation();
						onCancel();
					}
				}}
				className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[34rem] max-w-full max-h-[calc(100vh-2rem)] overflow-y-auto p-6 outline-none"
			>
				<form
					className="space-y-4"
					onSubmit={(e) => {
						e.preventDefault();
						if (!saving) void submit();
					}}
				>
					<h2 id={`${ids}-title`} className="text-fg text-lg font-semibold break-words">{title}</h2>
					<Field label={t("harness.mcp.form.name")} hint={t("harness.mcp.form.nameHint")} htmlFor={`${ids}-name`}>
						<input id={`${ids}-name`} ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} className={MONO} spellCheck={false} required />
					</Field>
					<div className="space-y-1">
						<span id={`${ids}-transport`} className="block text-fg text-sm font-medium">{t("harness.mcp.form.transport")}</span>
						<div
							role="radiogroup"
							aria-labelledby={`${ids}-transport`}
							className="inline-flex rounded-lg border border-edge p-0.5"
							onKeyDown={(event) => handleRadioGroupKeys(event, TRANSPORTS, transport, setTransport)}
						>
							{TRANSPORTS.map((option) => (
								<button
									key={option}
									type="button"
									role="radio"
									aria-checked={transport === option}
									tabIndex={transport === option ? 0 : -1}
									onClick={() => setTransport(option)}
									data-testid={`harness-mcp-transport-${option}`}
									className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${transport === option ? "bg-accent/15 text-accent" : "text-fg-3 hover:bg-fg/8 hover:text-fg"}`}
								>
									{t(option === "stdio" ? "harness.mcp.form.stdio" : "harness.mcp.form.http")}
								</button>
							))}
						</div>
					</div>
					{transport === "stdio" ? (
						<>
							<Field label={t("harness.mcp.form.command")} hint={t("harness.mcp.form.commandHint")} htmlFor={`${ids}-command`}>
								<input id={`${ids}-command`} value={command} onChange={(e) => setCommand(e.target.value)} className={`${MONO} streamer-private`} spellCheck={false} required />
							</Field>
							<Field label={t("harness.mcp.form.args")} hint={t("harness.mcp.form.argsHint")} htmlFor={`${ids}-args`}>
								<textarea id={`${ids}-args`} value={args} onChange={(e) => setArgs(e.target.value)} rows={3} className={`${MONO} resize-y streamer-private`} spellCheck={false} />
							</Field>
							<Field label={t("harness.mcp.form.cwd")} hint={t("harness.mcp.form.cwdHint")} htmlFor={`${ids}-cwd`}>
								<input id={`${ids}-cwd`} value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="~/" className={`${MONO} streamer-private`} spellCheck={false} />
							</Field>
							<FieldRows rows={env} onChange={setEnv} label={t("harness.mcp.form.env")} hint={t("harness.mcp.form.envHint", { base: baseEnv.join(", ") })} />
						</>
					) : (
						<>
							<Field label={t("harness.mcp.form.url")} hint={t("harness.mcp.form.urlHint")} htmlFor={`${ids}-url`}>
								<input id={`${ids}-url`} type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" className={`${MONO} streamer-private`} spellCheck={false} required />
							</Field>
							<FieldRows rows={headers} onChange={setHeaders} label={t("harness.mcp.form.headers")} hint={t("harness.mcp.form.headersHint")} />
						</>
					)}
					{server?.state === "on" && <p className="text-fg-3 text-xs">{t("harness.mcp.form.changedNote")}</p>}
					{error && <p role="alert" className="text-danger text-sm break-words" data-testid="harness-mcp-form-error">{error}</p>}
					<div className="flex flex-wrap justify-end gap-2 pt-1">
						<button type="button" onClick={onCancel} className={`px-4 py-2 text-sm rounded-lg text-fg-2 border border-edge hover:text-fg hover:bg-elevated-hover ${PRESS}`}>
							{t("harness.mcp.form.cancel")}
						</button>
						<button
							type="submit"
							disabled={saving}
							data-testid="harness-mcp-form-save"
							className={`px-4 py-2 text-sm font-medium rounded-lg bg-accent-fill text-white hover:bg-accent-fill-hover disabled:opacity-50 ${PRESS}`}
						>
							{t("harness.mcp.form.save")}
						</button>
					</div>
				</form>
			</div>
		</div>
	);
}
