import { HibernateIcon } from "../components/TaskIcons";
import { useT } from "../i18n";
import { TOUCH_TARGET } from "./touch-target";

interface HarnessSleepCardProps {
	/** Names the explanation, so the message box can point at it. */
	id: string;
	/** Terminal agents share the task; waking from this chat leaves them stopped. */
	terminalAgents: boolean;
	waking: boolean;
	onWake?: () => void;
}

/** Above the composer of a hibernated task: that it sleeps, and what wakes it. */
export function HarnessSleepCard({ id, terminalAgents, waking, onWake }: HarnessSleepCardProps) {
	const t = useT();
	return (
		<section
			aria-labelledby={`${id}-title`}
			className="flex flex-wrap items-center gap-3 rounded-2xl bg-warning/10 p-3 shadow-[0_0_0_1px_rgb(var(--warning)/0.3)]"
			data-testid="harness-hibernated"
		>
			<span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-warning/15 text-warning-strong">
				<HibernateIcon className="size-6" />
			</span>
			<div className="min-w-0 flex-1 basis-48">
				<h3 id={`${id}-title`} className="text-sm font-semibold text-fg text-balance">{t("harness.hibernatedTitle")}</h3>
				<p id={id} className="mt-0.5 text-sm text-fg-2 text-pretty">
					{t("harness.hibernated")}
					{terminalAgents && <> {t("harness.hibernatedTerminal")}</>}
				</p>
			</div>
			{onWake && (
				<button type="button" disabled={waking} className={`shrink-0 px-3 py-1.5 text-sm ${TOUCH_TARGET}`} onClick={onWake}>
					{t(waking ? "harness.waking" : "harness.wake")}
				</button>
			)}
		</section>
	);
}
