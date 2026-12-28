import type { HarnessApproval, HarnessApprovalFile } from "../../shared/harness-conversation";
import { type TFunction, type TranslationKey, useT } from "../i18n";
import { HarnessIcon } from "./HarnessIcon";

type Act = "create" | "replace" | "change" | "save";

const WORDS: Record<Act, { heading: TranslationKey; yes: TranslationKey; no: TranslationKey }> = {
	create: { heading: "approvalFile.create", yes: "approvalFile.createYes", no: "approvalFile.createNo" },
	replace: { heading: "approvalFile.replace", yes: "approvalFile.replaceYes", no: "approvalFile.replaceNo" },
	change: { heading: "approvalFile.change", yes: "approvalFile.changeYes", no: "approvalFile.changeNo" },
	save: { heading: "approvalFile.save", yes: "approvalFile.saveYes", no: "approvalFile.saveNo" },
};

const actOf = (file: HarnessApprovalFile): Act => (file.edits ? "change" : file.exists ? "replace" : "create");

export interface PlainApproval {
	heading: string;
	yes: string;
	no: string;
	/** Only new files in his own folder: nothing he has is touched. */
	safe: boolean;
	files: HarnessApprovalFile[];
}

/** The plain question of an approval about files; null for any other, which shows its calls in full. */
export function plainApproval(t: TFunction, approval: HarnessApproval): PlainApproval | null {
	const files = approval.calls.flatMap(({ file }) => (file ? [file] : []));
	if (!approval.folder || !approval.reviewable || files.length !== approval.calls.length) return null;
	const act = files.length === 1 ? actOf(files[0]) : "save";
	const words = WORDS[act];
	const outside = files.some((file) => file.outside);
	return {
		heading: t(outside ? "approvalFile.outside" : words.heading, { folder: approval.folder }),
		yes: t(words.yes),
		no: t(words.no),
		safe: !outside && files.every((file) => actOf(file) === "create"),
		files,
	};
}

/** What a simple table shows without hiding anything: no quoting, the same number of columns in every row. */
function tableOf(file: HarnessApprovalFile): string[][] | null {
	if (!/\.csv$/i.test(file.path) || !file.content || file.content.includes('"')) return null;
	const rows = file.content.replace(/\n$/, "").split("\n").map((line) => line.split(/;|,/));
	const mixed = file.content.includes(";") && file.content.includes(",");
	return !mixed && rows.length > 1 && rows[0].length > 1 && rows[0].length <= 8 && rows.every((row) => row.length === rows[0].length) ? rows : null;
}

function Text({ label, text }: { label: string; text: string }) {
	return (
		<pre tabIndex={0} role="region" aria-label={label} className="max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-base px-2.5 py-2 font-mono text-xs leading-relaxed text-fg-2 [overflow-wrap:anywhere]">
			{text}
		</pre>
	);
}

/** Each file with everything that goes into it, as he would see it in the file. */
export function ApprovalFiles({ files }: { files: readonly HarnessApprovalFile[] }) {
	const t = useT();
	return (
		<ul className="mt-2 flex flex-col gap-2" data-testid="approval-files">
			{files.map((file, index) => {
				const act = actOf(file);
				const table = tableOf(file);
				return (
					<li key={index} className="min-w-0 rounded-lg border border-edge p-3">
						<p className="flex flex-wrap items-baseline gap-x-2 text-sm">
							<HarnessIcon name="file-pen-line" className="size-4 shrink-0 self-center text-fg-2" />
							<span className="font-semibold text-fg [overflow-wrap:anywhere]">{file.path}</span>
							<span className="text-xs text-fg-3">{t(act === "create" ? "approvalFile.isNew" : act === "replace" ? "approvalFile.isThere" : "approvalFile.isPart")}</span>
						</p>
						{file.outside && <p className="mt-1 text-xs font-medium text-warning-strong">{t("approvalFile.isOutside")}</p>}
						<div className="mt-2 flex flex-col gap-2">
							{table ? (
								<div tabIndex={0} role="region" aria-label={file.path} className="max-h-60 overflow-auto">
									<table className="w-full text-start text-sm tabular-nums">
										<thead><tr>{table[0].map((cell, at) => <th key={at} scope="col" className="border-b border-edge py-1.5 pe-4 text-start font-medium text-fg-2">{cell}</th>)}</tr></thead>
										<tbody>{table.slice(1).map((row, at) => <tr key={at}>{row.map((cell, column) => <td key={column} className="py-1.5 pe-4 text-fg">{cell}</td>)}</tr>)}</tbody>
									</table>
								</div>
							) : file.content !== undefined ? (
								file.content ? <Text label={file.path} text={file.content} /> : <p className="text-xs text-fg-3">{t("approvalFile.empty")}</p>
							) : (
								file.edits?.map((edit, at) => (
									<div key={at} className="flex flex-col gap-1">
										<span className="text-xs text-fg-3">{t("approvalFile.before")}</span>
										<Text label={t("approvalFile.before")} text={edit.before} />
										<span className="text-xs text-fg-3">{t("approvalFile.after")}</span>
										{edit.after ? <Text label={t("approvalFile.after")} text={edit.after} /> : <p className="text-xs text-fg-2">{t("approvalFile.removed")}</p>}
									</div>
								))
							)}
						</div>
					</li>
				);
			})}
		</ul>
	);
}
