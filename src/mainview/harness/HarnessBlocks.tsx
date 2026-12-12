import { memo, useEffect, useId, useState } from "react";
import type { HarnessToolResult } from "../../shared/harness-conversation";
import Tooltip from "../components/Tooltip";
import { PathLink, TaskRefScopeContext } from "../components/TaskRefText";
import { useT } from "../i18n";

/** Lines of a running tool's output shown under its header while it runs. */
export const RUNNING_TAIL_LINES = 8;
const COPIED_MS = 1500;
const PATH_TOOLS = new Set(["read", "edit", "write"]);

export type ToolState = "running" | "done" | "failed" | "unfinished";

export interface ToolCardProps {
	name: string;
	args: Record<string, unknown>;
	result?: HarnessToolResult;
	tail?: string;
	state: ToolState;
	projectId: string;
	taskId: string;
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const lines = (text: string): string[] => text.replace(/\n$/, "").split("\n");

/** The header's one line: what the call did, never the whole payload. */
export function toolSummary(name: string, args: Record<string, unknown>): string {
	if (name === "bash") return lines(str(args.command))[0] ?? "";
	if (PATH_TOOLS.has(name) && str(args.path)) return str(args.path);
	const json = JSON.stringify(args);
	return json === "{}" ? "" : json;
}

/** Added and removed lines of a unified patch, its file headers left out. */
export function diffStat(patch: string): { added: number; removed: number } {
	let added = 0;
	let removed = 0;
	for (const line of patch.split("\n")) {
		if (line.startsWith("+") && !line.startsWith("+++")) added++;
		else if (line.startsWith("-") && !line.startsWith("---")) removed++;
	}
	return { added, removed };
}

function diffLines(name: string, args: Record<string, unknown>, result?: HarnessToolResult): string[] | null {
	if (name === "edit" && result?.patch) return lines(result.patch);
	if (name === "write" && str(args.content)) return lines(str(args.content)).map((line) => `+${line}`);
	return null;
}

/** What Copy puts on the clipboard: the diff for a change, otherwise the output. */
export function toolCopyText(name: string, args: Record<string, unknown>, result?: HarnessToolResult, tail?: string): string {
	if (name === "edit" && result?.patch) return result.patch;
	if (name === "write" && str(args.content)) return str(args.content);
	return result?.text ?? tail ?? "";
}

function CopyButton({ text, label }: { text: string; label: string }) {
	const t = useT();
	const [copied, setCopied] = useState<boolean | null>(null);
	useEffect(() => {
		if (copied === null) return;
		const timer = setTimeout(() => setCopied(null), COPIED_MS);
		return () => clearTimeout(timer);
	}, [copied]);
	const said = copied === null ? label : copied ? t("harness.copied") : t("harness.copyFailed");
	return (
		<Tooltip content={said}>
			<button
				type="button"
				aria-label={said}
				onClick={() => navigator.clipboard.writeText(text).then(() => setCopied(true), () => setCopied(false))}
				className="absolute right-1 top-1 flex size-7 items-center justify-center rounded-md bg-raised/80 text-fg-3 hover:bg-raised-hover hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent max-sm:size-[44px] [@media(pointer:coarse)]:size-[44px]"
				data-testid="harness-tool-copy"
			>
				<svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
					{copied ? <path d="M3 8.5l3 3 7-7" /> : <><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" /></>}
				</svg>
			</button>
		</Tooltip>
	);
}

function StatusGlyph({ state }: { state: ToolState }) {
	if (state === "running") return <span aria-hidden="true" className="size-3 shrink-0 rounded-full border-2 border-fg-3 border-t-transparent motion-safe:animate-spin" />;
	const glyph = state === "done" ? "✓" : state === "failed" ? "✕" : "–";
	const tone = state === "done" ? "text-success" : state === "failed" ? "text-danger" : "text-fg-muted";
	return <span aria-hidden="true" className={`w-3 shrink-0 text-center text-xs ${tone}`}>{glyph}</span>;
}

const BOX = "max-h-80 overflow-auto whitespace-pre rounded-md bg-raised px-2.5 py-2 font-mono text-xs leading-relaxed text-fg-2";

/** One tool call, collapsed to a line; its output and diff open below the header (H3 UX plan). */
export const ToolCard = memo(function ToolCard({ name, args, result, tail, state, projectId, taskId }: ToolCardProps) {
	const t = useT();
	const bodyId = useId();
	const [open, setOpen] = useState(false);
	const summary = toolSummary(name, args);
	const diff = diffLines(name, args, result);
	const stat = diff ? diffStat(diff.join("\n")) : null;
	const word = state === "running" ? t("harness.toolRunning") : state === "failed" ? t("harness.toolFailed") : state === "unfinished" ? t("harness.toolNoResult") : null;
	const output = result?.text ?? tail ?? "";
	const copy = toolCopyText(name, args, result, tail);
	const path = PATH_TOOLS.has(name) ? str(args.path) : "";
	const runningTail = state === "running" && !open && tail ? lines(tail).slice(-RUNNING_TAIL_LINES).join("\n") : "";
	const firstError = state === "failed" && !open ? lines(output).find((line) => line.trim()) : undefined;

	return (
		<div className="min-w-0 rounded-lg bg-base text-sm shadow-[0_0_0_1px_rgb(var(--border-default))]" data-testid="harness-tool-card" data-tool={name} data-state={state}>
			<button
				type="button"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => setOpen((value) => !value)}
				className="flex min-h-9 w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-raised-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]"
			>
				<StatusGlyph state={state} />
				{word && <span className={`shrink-0 text-xs ${state === "failed" ? "text-danger" : "text-fg-3"}`}>{word}</span>}
				<span className="shrink-0 font-mono text-xs text-fg-3">{name}</span>
				<span className="min-w-0 flex-1 truncate font-mono text-xs text-fg-2">{summary}</span>
				{stat && (
					<span className="shrink-0 font-mono text-xs tabular-nums">
						<span className="text-success">+{stat.added}</span> <span className="text-danger">−{stat.removed}</span>
					</span>
				)}
				<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3 shrink-0 text-fg-muted transition-transform ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5">
					<path d="M6 4l4 4-4 4" />
				</svg>
			</button>
			{firstError && <p className="truncate px-2.5 pb-1.5 font-mono text-xs text-danger">{firstError}</p>}
			{runningTail && (
				<pre className={`${BOX} mx-2.5 mb-2`} data-testid="harness-tool-tail">
					{runningTail}
				</pre>
			)}
			{/* No display class while hidden: Tailwind's `flex` would override the attribute and leave the padding showing. */}
			<div id={bodyId} hidden={!open} className={open ? "flex flex-col gap-2 px-2.5 pb-2.5" : undefined} data-testid="harness-tool-body">
				{open && (
					<>
						{path && (
							<TaskRefScopeContext.Provider value={{ projectId, taskId }}>
								<p className="min-w-0 text-xs">
									<PathLink path={path}>
										<span className="font-mono text-fg-2">{path}</span>
									</PathLink>
								</p>
							</TaskRefScopeContext.Provider>
						)}
						{name === "bash" && str(args.command) && <pre className={BOX}>{`$ ${str(args.command)}`}</pre>}
						{!PATH_TOOLS.has(name) && name !== "bash" && <pre className={BOX}>{JSON.stringify(args, null, 2)}</pre>}
						<div className="relative">
							{diff ? (
								<pre className={BOX} data-testid="harness-tool-diff">
									{diff.map((line, index) => (
										<span
											key={index}
											className={`block ${line.startsWith("+") && !line.startsWith("+++") ? "bg-success/10 text-success" : line.startsWith("-") && !line.startsWith("---") ? "bg-danger/10 text-danger" : ""}`}
										>
											{line || " "}
										</span>
									))}
								</pre>
							) : (
								<pre className={`${BOX} ${state === "failed" ? "text-danger" : ""}`} data-testid="harness-tool-output">
									{output || (state === "running" ? "" : t("harness.toolNoOutput"))}
								</pre>
							)}
							{copy && <CopyButton text={copy} label={diff ? t("harness.copyDiff") : t("harness.copyOutput")} />}
						</div>
					</>
				)}
			</div>
		</div>
	);
});

/** The model's reasoning, collapsed; a redacted block only says that it was hidden. */
export const ThinkingCard = memo(function ThinkingCard({ text, redacted = false, streaming = false }: { text: string; redacted?: boolean; streaming?: boolean }) {
	const t = useT();
	const bodyId = useId();
	const [open, setOpen] = useState(false);
	if (redacted) return <p className="text-xs text-fg-muted" data-testid="harness-thinking-hidden">{t("harness.thinkingHidden")}</p>;
	return (
		<div className="min-w-0" data-testid="harness-thinking">
			<button
				type="button"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => setOpen((value) => !value)}
				className="-mx-1 flex min-h-7 items-center gap-1 rounded-md px-1 text-xs text-fg-3 hover:text-fg-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]"
			>
				<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3 transition-transform ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5">
					<path d="M6 4l4 4-4 4" />
				</svg>
				{streaming ? t("harness.thinking") : t("harness.thought")}
			</button>
			<div id={bodyId} hidden={!open}>
				{open && <p className="mt-1 whitespace-pre-wrap break-words border-l-2 border-edge pl-3 text-xs leading-relaxed text-fg-3">{text}</p>}
			</div>
		</div>
	);
});
