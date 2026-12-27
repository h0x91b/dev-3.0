import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { FirstVersionPlan, FirstVersionPlanResult, LeftOutReason } from "../../shared/types";
import { useT, type TranslationKey } from "../i18n";
import { api } from "../rpc";
import { formatBytes } from "../utils/formatBytes";
import { useFocusTrap } from "../utils/useFocusTrap";

export interface PlainFolder {
	path: string;
	/** Git can be set up in the folder itself. */
	canUseGit: boolean;
	/** The bigger repository the folder sits in, when that one keeps none of its files. */
	insideRepo?: string;
	/** Git is not installed at all. */
	gitMissing?: boolean;
}

export type PlainFolderAnswer = { kind: "direct" } | { kind: "git"; plans: FirstVersionPlan[] };

export interface PlainFolderQuestion {
	folders: PlainFolder[];
	/** The files changed after the user approved the list: show the new one. */
	changed: boolean;
}

const LEFT_OUT_LABELS = {
	secret: "plainFolder.reason.secret",
	large: "plainFolder.reason.large",
	dependencies: "plainFolder.reason.dependencies",
	ignored: "plainFolder.reason.ignored",
	repository: "plainFolder.reason.repository",
	unreadable: "plainFolder.reason.unreadable",
} as const satisfies Record<LeftOutReason, TranslationKey>;

/** Rows drawn per list; the rest is counted under it. */
const MAX_ROWS = 500;

const PRIMARY = "w-full px-4 py-2.5 bg-accent-fill text-white text-sm font-semibold rounded-xl hover:bg-accent-fill-hover transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
const SECONDARY = "secondary-lift w-full px-4 py-2.5 bg-raised border border-edge rounded-xl text-fg-2 text-sm font-medium hover:border-edge-active hover:text-fg transition-colors";
const GHOST = "px-4 py-1.5 text-fg-3 text-sm hover:text-fg transition-colors rounded-lg";

function folderName(path: string): string {
	return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function FileRows({ rows }: { rows: { path: string; note: string }[] }) {
	const t = useT();
	return (
		<ul tabIndex={0} className="max-h-40 overflow-y-auto rounded-lg bg-base border border-edge px-2.5 py-2 space-y-1">
			{rows.slice(0, MAX_ROWS).map((row) => (
				<li key={row.path} className="flex items-baseline justify-between gap-3 text-xs">
					<span className="text-fg-2 font-mono break-all">{row.path}</span>
					<span className="text-fg-3 flex-shrink-0 tabular-nums">{row.note}</span>
				</li>
			))}
			{rows.length > MAX_ROWS && <li className="text-fg-3 text-xs">{t.plural("plainFolder.moreFiles", rows.length - MAX_ROWS)}</li>}
		</ul>
	);
}

function LeftOut({ files, base, className }: { files: FirstVersionPlan["leftOut"]; base: "plainFolder.leftOut" | "plainFolder.copied"; className: string }) {
	const t = useT();
	if (files.length === 0) return null;
	return (
		<>
			<p className={`${className} text-sm`}>{t.plural(base, files.length)}</p>
			<FileRows rows={files.map((file) => ({ path: file.path, note: t(LEFT_OUT_LABELS[file.reason]) }))} />
		</>
	);
}

function PlanSection({ path, result }: { path: string; result: FirstVersionPlanResult | undefined }) {
	const t = useT();
	return (
		<section className="space-y-2">
			<p className="text-fg text-xs font-mono break-all streamer-private">{path}</p>
			{!result ? (
				<p role="status" className="text-fg-3 text-sm">{t("plainFolder.listing")}</p>
			) : !result.ok ? (
				<p role="alert" className="text-danger text-sm">
					{result.reason === "too-big" ? t("plainFolder.tooBig") : t("plainFolder.listFailed", { error: result.error ?? "" })}
				</p>
			) : (
				<>
					{result.plan.files.length > 0 ? (
						<>
							<p className="text-fg-2 text-sm">
								{t.plural("plainFolder.included", result.plan.files.length, { size: formatBytes(result.plan.totalBytes) })}
							</p>
							<FileRows rows={result.plan.files.map((file) => ({ path: file.path, note: formatBytes(file.size) }))} />
						</>
					) : (
						<p className={`text-sm ${result.plan.leftOut.length > 0 ? "text-warning-strong" : "text-fg-2"}`}>
							{t(result.plan.leftOut.length > 0 ? "plainFolder.noneIncluded" : "plainFolder.empty")}
						</p>
					)}
					<LeftOut files={result.plan.leftOut.filter((file) => !file.copied)} base="plainFolder.leftOut" className="text-warning-strong" />
					<LeftOut files={result.plan.leftOut.filter((file) => file.copied)} base="plainFolder.copied" className="text-fg-2" />
				</>
			)}
		</section>
	);
}

/** Folders without Git: work on the files themselves, or save a first version the user has seen listed. */
export default function PlainFolderDialog({ question, onAnswer }: {
	question: PlainFolderQuestion;
	onAnswer: (answer: PlainFolderAnswer | null) => void;
}) {
	const t = useT();
	const trapRef = useFocusTrap<HTMLDivElement>();
	const { folders, changed } = question;
	const [step, setStep] = useState<"choose" | "git">(changed ? "git" : "choose");
	const [results, setResults] = useState<Record<string, FirstVersionPlanResult>>({});
	const blocked = folders.find((folder) => !folder.canUseGit);

	useEffect(() => {
		if (step !== "git") return;
		let live = true;
		setResults({});
		for (const { path } of folders) {
			api.request.planFirstVersion({ path })
				.catch((err): FirstVersionPlanResult => ({ ok: false, reason: "failed", error: String(err) }))
				.then((result) => {
					if (live) setResults((current) => ({ ...current, [path]: result }));
				});
		}
		return () => { live = false; };
	}, [step, folders]);

	const plans = folders.flatMap(({ path }) => {
		const result = results[path];
		return result?.ok ? [result.plan] : [];
	});

	return createPortal(
		<div
			className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 glass-scrim"
			onMouseDown={(e) => {
				e.stopPropagation();
				if (e.target === e.currentTarget) onAnswer(null);
			}}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="plain-folder-title"
				tabIndex={-1}
				className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[30rem] max-w-[calc(100vw-2rem)] max-h-[calc(100vh-2rem)] overflow-y-auto p-6 space-y-5 outline-none"
			>
				{step === "choose" ? (
					<>
						<div className="space-y-2">
							<h2 id="plain-folder-title" className="text-fg text-lg font-semibold">{t.plural("plainFolder.title", folders.length)}</h2>
							<ul className="space-y-0.5 max-h-24 overflow-y-auto">
								{folders.map(({ path }) => (
									<li key={path} className="text-fg-3 text-xs font-mono break-all streamer-private">{path}</li>
								))}
							</ul>
						</div>
						<div className="space-y-3">
							<p className="text-fg-2 text-sm leading-6">{t("plainFolder.directBody")}</p>
							<button type="button" className={PRIMARY} onClick={() => onAnswer({ kind: "direct" })}>
								{t.plural("plainFolder.direct", folders.length)}
							</button>
						</div>
						<div className="space-y-3 border-t border-edge pt-5">
							{blocked ? (
								<p className="text-fg-3 text-sm leading-6">
									{blocked.gitMissing ? t("plainFolder.gitMissing") : blocked.insideRepo
										? t("plainFolder.insideRepo", { folder: folderName(blocked.path), repo: folderName(blocked.insideRepo) })
										: t("plainFolder.gitUnreadable", { folder: folderName(blocked.path) })}
								</p>
							) : (
								<>
									<p className="text-fg-3 text-sm leading-6">{t("plainFolder.gitBody")}</p>
									<button type="button" className={SECONDARY} onClick={() => setStep("git")}>{t("plainFolder.git")}</button>
								</>
							)}
						</div>
						<div className="flex justify-end">
							<button type="button" className={GHOST} onClick={() => onAnswer(null)}>{t("addProject.cancel")}</button>
						</div>
					</>
				) : (
					<>
						<h2 id="plain-folder-title" className="text-fg text-lg font-semibold">{t("plainFolder.reviewTitle")}</h2>
						{changed && <p role="status" className="text-warning-strong text-sm">{t("plainFolder.changed")}</p>}
						{folders.map(({ path }) => <PlanSection key={path} path={path} result={results[path]} />)}
						<p className="text-fg-3 text-xs leading-5">{t("plainFolder.reviewNote")}</p>
						<div className="flex items-center justify-end gap-2">
							<button type="button" className={GHOST} onClick={() => setStep("choose")}>{t("plainFolder.back")}</button>
							<button
								type="button"
								disabled={plans.length < folders.length}
								onClick={() => onAnswer({ kind: "git", plans })}
								className="px-4 py-2 bg-accent-fill text-white text-sm font-semibold rounded-lg hover:bg-accent-fill-hover transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
							>
								{t("plainFolder.save")}
							</button>
						</div>
					</>
				)}
			</div>
		</div>,
		document.body,
	);
}
