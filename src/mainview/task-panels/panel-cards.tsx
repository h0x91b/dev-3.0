/** The card and the failed-read line the dock's read-only tabs (Session, Context) are built from. */
import { HarnessIcon } from "../harness/HarnessIcon";
import { useT } from "../i18n";

export function Section({ title, meta, testId, children }: { title: string; meta?: string; testId: string; children: React.ReactNode }) {
	return (
		<section className="harness-session-card rounded-xl bg-base/50 px-3.5 py-3 shadow-[0_0_0_1px_rgb(var(--border-default)/0.55)]" data-testid={testId}>
			<div className="mb-2 flex items-baseline gap-2">
				<h3 className="min-w-0 flex-1 truncate text-micro font-bold uppercase tracking-[0.07em] text-fg-2">{title}</h3>
				{meta && <span className="flex-shrink-0 text-micro text-fg-3">{meta}</span>}
			</div>
			<div className="flex flex-col text-sm-plus text-fg">{children}</div>
		</section>
	);
}

export function FailedLine({ message, onRetry }: { message: string; onRetry: () => void }) {
	const t = useT();
	return (
		<p className="flex items-center gap-2 text-xs text-fg-3" role="status">
			<span className="min-w-0 flex-1 truncate">{message}</span>
			<button type="button" onClick={onRetry} className="shrink-0 rounded-md px-1.5 py-0.5 text-accent hover:text-accent-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60">
				{t("sessionPanel.retry")}
			</button>
		</p>
	);
}

/** A {@link Section} whose header opens and closes its body; the header is the button, as a disclosure reads. */
export function DisclosureSection({ title, meta, testId, open, onToggle, children }: { title: string; meta?: string; testId: string; open: boolean; onToggle: () => void; children: React.ReactNode }) {
	const bodyId = `${testId}-body`;
	return (
		<section className="harness-session-card rounded-xl bg-base/50 px-3.5 py-3 shadow-[0_0_0_1px_rgb(var(--border-default)/0.55)]" data-testid={testId}>
			<button
				type="button"
				onClick={onToggle}
				aria-expanded={open}
				aria-controls={bodyId}
				className="-mx-1.5 -my-1 flex w-[calc(100%+0.75rem)] items-baseline gap-2 rounded-md px-1.5 py-1 text-left hover:bg-raised-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
			>
				<HarnessIcon name="chevron-right" className={`size-3 shrink-0 self-center text-fg-3 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
				<h3 className="min-w-0 flex-1 truncate text-micro font-bold uppercase tracking-[0.07em] text-fg-2">{title}</h3>
				{meta && <span className="flex-shrink-0 text-micro tabular-nums text-fg-3">{meta}</span>}
			</button>
			{open && (
				<div id={bodyId} className="mt-2 flex flex-col text-sm-plus text-fg">
					{children}
				</div>
			)}
		</section>
	);
}
