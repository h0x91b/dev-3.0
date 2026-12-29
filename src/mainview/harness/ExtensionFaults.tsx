import { type ComponentProps, type KeyboardEvent, type MouseEvent, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChatExtensionFault, ExtensionFaultKind } from "../../shared/extension-faults";
import Tooltip from "../components/Tooltip";
import { type TranslationKey, useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { HARNESS_COLUMN } from "./column";
import { HarnessIcon } from "./HarnessIcon";

const REASON: Partial<Record<ExtensionFaultKind, TranslationKey>> = {
	load: "harness.extensionFault.short.load",
	"load-timeout": "harness.extensionFault.short.loadTimeout",
	hook: "harness.extensionFault.short.hook",
	"hook-timeout": "harness.extensionFault.short.hookTimeout",
	"refused-change": "harness.extensionFault.short.refusedChange",
	"tool-left-out": "harness.extensionFault.short.toolLeftOut",
};

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60";
const STEP = `${FOCUS_RING} grid min-w-8 shrink-0 place-items-center text-warning-strong transition-colors hover:bg-warning/15 aria-disabled:opacity-60 max-sm:min-w-[44px] [@media(pointer:coarse)]:min-w-[44px]`;
/** In a narrow pane the reason needs the room: these two are in the opened text. */
const WIDE_ONLY = "hidden [@container(min-width:34rem)]:grid";

const keyOf = ({ id, at }: ChatExtensionFault): string => `${id}:${at}`;
// The composer keeps its focus, and with it the draft's caret and the phone's keyboard.
const keepFocus = (event: MouseEvent) => event.preventDefault();

/** The extensions this chat goes on without, or with a part missing: one line whatever their number, newest first. */
export function ExtensionFaults({ projectId, taskId, faults, onGone }: { projectId: string; taskId: string; faults: readonly ChatExtensionFault[]; onGone: () => void }) {
	const t = useT();
	const textId = useId();
	const root = useRef<HTMLDivElement>(null);
	const ordered = useMemo(() => [...faults].sort((a, b) => b.at.localeCompare(a.at)), [faults]);
	/** The one the user stepped to; once it is gone, the one now in its place. */
	const [picked, setPicked] = useState<{ key: string | null; index: number }>({ key: null, index: 0 });
	const [openKey, setOpenKey] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const focused = useRef(false);
	const gone = useRef(onGone);
	gone.current = onGone;
	useLayoutEffect(() => {
		// The line goes while the keyboard stands on it: focus moves on instead of dropping to the page.
		if (ordered.length > 0 || !focused.current) return;
		focused.current = false;
		gone.current();
	}, [ordered.length]);
	const known = ordered.findIndex((fault) => keyOf(fault) === picked.key);
	const at = known >= 0 ? known : Math.min(picked.index, ordered.length - 1);
	const fault = ordered[at];
	const open = !!fault && openKey === keyOf(fault);
	useEffect(() => {
		if (!open) return;
		const away = (event: PointerEvent) => {
			if (!root.current?.contains(event.target as Node)) setOpenKey(null);
		};
		// A mouse leaves the focus in the composer, where Escape would stop the turn instead.
		const escape = (event: globalThis.KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setOpenKey(null);
		};
		document.addEventListener("pointerdown", away);
		document.addEventListener("keydown", escape, true);
		return () => {
			document.removeEventListener("pointerdown", away);
			document.removeEventListener("keydown", escape, true);
		};
	}, [open]);
	if (!fault) return null;

	const { id, name, kind, why, paused } = fault;
	const several = ordered.length > 1;
	const reason = REASON[kind];
	const step = (by: number) => {
		const index = (at + by + ordered.length) % ordered.length;
		setPicked({ key: keyOf(ordered[index]), index });
		setOpenKey(null);
	};
	const act = async (work: () => Promise<unknown>, done: string | null, failed: (error: string) => string) => {
		if (busy) return;
		setBusy(true);
		setPicked({ key: keyOf(fault), index: at });
		try {
			await work();
			if (done) toast.info(done);
		} catch (error) {
			toast.error(failed(String((error as Error)?.message ?? error)));
		} finally {
			setBusy(false);
		}
	};
	const ids = { projectId, taskId, extensionId: id };
	const didNotWork = (error: string) => t("harness.extensionFault.failed", { error });
	const tryAgain = () => void act(() => api.request.clearHarnessExtensionFaults(ids), t("harness.extensionFault.starts", { name }), didNotWork);
	const dismiss = () => void act(() => api.request.hideHarnessExtensionFault(ids), null, didNotWork);
	const turnOff = () => void act(async () => {
		await api.request.setExtensionEnabled({ id, enabled: false });
		await api.request.clearHarnessExtensionFaults(ids);
	}, t("harness.extensionFault.off", { name }), (error) => t("harness.extensionFault.turnOffFailed", { name, error }));
	const onKeyDown = (event: KeyboardEvent) => {
		if (several && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
			event.preventDefault();
			step(event.key === "ArrowDown" ? 1 : -1);
		}
	};
	const iconButton = (label: TranslationKey, icon: ComponentProps<typeof HarnessIcon>["name"], onClick: () => void, testId: string, className = "") => (
		<Tooltip content={t(label)} placement="top">
			<button type="button" aria-label={t(label)} aria-disabled={busy || undefined} className={`${STEP} ${className}`} onMouseDown={keepFocus} onClick={onClick} data-testid={testId}>
				<HarnessIcon name={icon} className="size-3.5" />
			</button>
		</Tooltip>
	);
	return (
		<div
			ref={root}
			className={`${HARNESS_COLUMN} shrink-0 pb-1.5 pt-1`}
			onKeyDown={onKeyDown}
			onFocus={() => { focused.current = true; }}
			onBlur={() => { focused.current = false; }}
			data-testid="harness-extension-faults"
			data-chat-edge="line"
		>
			<div className="relative">
			{open && (
				<div id={textId} className="absolute inset-x-0 bottom-full z-10 mb-1 flex max-h-[40vh] flex-col gap-2 overflow-y-auto rounded-[0.625rem] border border-edge bg-overlay p-3 text-sm shadow-xl" data-testid="harness-extension-fault-text">
					<p className="font-medium text-fg text-pretty">{t(paused ? "harness.extensionFault.paused" : kind === "tool-left-out" ? "harness.extensionFault.partly" : "harness.extensionFault.faulted", { name })}</p>
					<p className="select-text font-mono text-xs text-fg-2 [overflow-wrap:anywhere]">{why}</p>
					<span className="dev3-ui flex flex-wrap gap-2">
						{paused && <button type="button" className="text-xs" aria-disabled={busy || undefined} onClick={tryAgain}>{t("harness.extensionFault.tryAgain")}</button>}
						<button type="button" className="text-xs" aria-disabled={busy || undefined} onClick={turnOff}>{t("harness.extensionFault.turnOff")}</button>
					</span>
				</div>
			)}
			<div role="group" aria-label={t("harness.extensionFault.label")} className="flex h-9 w-full min-w-0 items-stretch overflow-hidden rounded-[0.625rem] bg-warning/10 [container-type:inline-size] text-sm-plus max-sm:h-[44px] [@media(pointer:coarse)]:h-[44px]" data-testid="harness-extension-fault">
				<Tooltip content={why} placement="top" disabled={open}>
					<button
						type="button"
						aria-expanded={open}
						aria-controls={open ? textId : undefined}
						className={`${FOCUS_RING} flex min-w-0 flex-1 items-center gap-2.5 rounded-[inherit] px-3 text-left transition-colors hover:bg-warning/15`}
						onMouseDown={keepFocus}
						onClick={() => setOpenKey(open ? null : keyOf(fault))}
						data-testid="harness-extension-fault-show"
					>
						<HarnessIcon name="triangle-alert" className="size-3.5 shrink-0 text-warning-strong" />
						<span role="status" className="min-w-0 truncate">
							<span className="font-semibold text-warning-strong">{t(paused ? "harness.extensionFault.short.paused" : kind === "tool-left-out" ? "harness.extensionFault.short.partly" : "harness.extensionFault.short.faulted", { name })}</span>
							{reason && <span className="text-fg-2"> {t(reason)}</span>}
						</span>
					</button>
				</Tooltip>
				{several && (
					<>
						<span className="flex shrink-0 items-center px-1 text-xs font-semibold tabular-nums text-warning-strong" data-testid="harness-extension-position">{t("harness.extensionFault.position", { at: String(at + 1), total: String(ordered.length) })}</span>
						{iconButton("harness.extensionFault.previous", "chevron-up", () => step(-1), "harness-extension-previous")}
						{iconButton("harness.extensionFault.next", "chevron-down", () => step(1), "harness-extension-next")}
					</>
				)}
				{paused && iconButton("harness.extensionFault.tryAgain", "refresh-cw", tryAgain, "harness-extension-clear", WIDE_ONLY)}
				{iconButton("harness.extensionFault.turnOff", "power", turnOff, "harness-extension-off", WIDE_ONLY)}
				{iconButton("harness.extensionFault.dismiss", "x", dismiss, "harness-extension-dismiss")}
			</div>
			</div>
		</div>
	);
}
