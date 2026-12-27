import { type ReactNode, useEffect, useRef } from "react";
import { SAMPLE_OFFERS } from "../../../shared/first-start";
import { HarnessIcon } from "../../harness/HarnessIcon";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { useT } from "../../i18n";

function Part({ n, title, children }: { n: number; title: string; children: ReactNode }) {
	return (
		<section className="rounded-2xl border border-edge bg-glass-card p-4 min-w-0">
			<h3 className="flex items-center gap-2 text-fg text-sm font-semibold mb-2.5">
				<span aria-hidden="true" className="size-5 shrink-0 rounded-full bg-accent/15 text-accent text-xs flex items-center justify-center">{n}</span>
				{title}
			</h3>
			{children}
		</section>
	);
}

/** What a job comes to, for somebody without an AI yet. Its files are the sample ones, so it shows only what they hold. */
export default function FinishedExample({ onBack }: { onBack: () => void }) {
	const t = useT();
	const heading = useRef<HTMLHeadingElement>(null);
	useEffect(() => heading.current?.focus(), []);
	useEscapeKey(onBack);
	const files = [t("firstStart.sample.alder"), t("firstStart.sample.birch"), t("firstStart.sample.cedar")];
	const missing = t("firstStart.demo.notStated");
	const extra = t("firstStart.demo.extra");
	const included = t("firstStart.demo.included");
	const days = (count: number) => t.plural("firstStart.demo.days", count);
	const rows = [
		["Alder Print", "410 EUR", included, days(7), days(30)],
		["Birch Studio", "520 EUR", included, days(3), days(14)],
		["Cedar & Co", "380 EUR", extra, days(14), missing],
	];
	const head = [t("firstStart.demo.supplier"), t("firstStart.demo.price"), t("firstStart.demo.delivery"), t("firstStart.demo.ready"), t("firstStart.demo.reprint")];
	return (
		<div data-testid="first-start-example">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-4">
				<h2 ref={heading} tabIndex={-1} className="flex-1 min-w-[14rem] text-fg text-2xl font-semibold text-balance outline-none">{t("firstStart.demo.title")}</h2>
				<span className="rounded-full border border-edge px-3 py-1 text-fg-2 text-xs">{t("firstStart.demo.note")}</span>
			</div>
			<div className="grid md:grid-cols-[17rem_minmax(0,1fr)] gap-2.5">
				<Part n={1} title={t("firstStart.demo.folder")}>
					<ul className="space-y-2">
						{SAMPLE_OFFERS.map((file, index) => (
							<li key={file} className="rounded-lg bg-base/60 px-3 py-2">
								<p className="text-fg text-xs font-medium">{file}</p>
								{/* The part after the heading: what the table is made of. */}
								<p className="text-fg-2 text-xs mt-1 whitespace-pre-line">{files[index].split("\n\n")[1]?.trim()}</p>
							</li>
						))}
					</ul>
				</Part>
				<div className="space-y-2.5 min-w-0">
					<Part n={2} title={t("firstStart.demo.asked")}>
						<p className="rounded-lg border-s-2 border-accent bg-accent/10 px-3.5 py-2.5 text-fg text-sm text-pretty">{t("firstStart.example.documents.ask")}</p>
					</Part>
					<Part n={3} title={t("firstStart.demo.result")}>
						<div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t("firstStart.demo.result")}>
							<table className="w-full text-sm">
								<thead><tr>{head.map((cell) => <th key={cell} scope="col" className="py-1.5 pe-3 text-start text-fg-2 text-xs font-medium align-bottom">{cell}</th>)}</tr></thead>
								<tbody>
									{rows.map(([name, ...cells]) => (
										<tr key={name} className="border-t border-edge">
											<th scope="row" className="py-1.5 pe-3 text-start text-fg font-medium whitespace-nowrap">{name}</th>
											{cells.map((cell, index) => <td key={index} className={`py-1.5 pe-3 whitespace-nowrap tabular-nums ${cell === missing || cell === extra ? "text-warning" : "text-fg"}`}>{cell}</td>)}
										</tr>
									))}
								</tbody>
							</table>
						</div>
						<p className="text-fg text-sm mt-2.5 text-pretty"><strong>{t("firstStart.demo.missingTitle")}</strong> {t("firstStart.demo.missing")}</p>
						<p className="text-fg-2 text-xs mt-2 text-pretty">{t("firstStart.demo.saved")}</p>
					</Part>
				</div>
			</div>
			<div className="flex flex-wrap items-center gap-3 mt-4">
				<button type="button" onClick={onBack} data-testid="first-start-example-back" className="inline-flex items-center justify-center gap-2 px-6 min-h-[44px] md:min-h-[40px] max-sm:w-full rounded-xl bg-accent-fill text-white text-sm font-semibold hover:bg-accent-fill-hover transition-[background-color,transform] active:scale-[0.96]">
					{t("firstStart.demo.mine")}
					<HarnessIcon name="arrow-right" className="size-4" />
				</button>
				<p className="flex-1 min-w-[12rem] text-fg-2 text-xs text-pretty">{t("firstStart.demo.needsAi")}</p>
			</div>
		</div>
	);
}
