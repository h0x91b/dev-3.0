import { useId, useRef, useState } from "react";
import { KIND_NAME_MAX, type KindSaved, type SubagentKind, type SubagentKindInput } from "../../shared/harness-subagent-kinds";
import type { SubagentRoleView } from "../../shared/harness-subagent-roles";
import { confirm } from "../confirm";
import { useT } from "../i18n";
import { api } from "../rpc";
import { ROLE_BUTTON } from "./role-buttons";
import { NEW_KIND, SubagentKindForm } from "./SubagentKindForm";
import { SubagentKindModel } from "./SubagentKindModel";
import { ACCESS_NAME, KINDS_FILE_SHOWN, kindProblemText, kindRefusalText, useSubagentKinds } from "./subagent-kinds";
import type { Dev3Launch } from "./use-dev3-launch";

const inputOf = ({ name, when, access, instructions, choice, projectId }: SubagentKind): SubagentKindInput => ({ name, when, access, instructions, choice, projectId });

/** The user's own subagents under the built-in ones. The model is saved at once from its row; the rest in the form. */
export function OwnSubagents({ launch, settings }: { launch: Dev3Launch; settings: SubagentRoleView }) {
	const t = useT();
	const id = useId();
	const { list, reload } = useSubagentKinds();
	const [open, setOpen] = useState<{ start: SubagentKindInput; edits?: SubagentKind } | null>(null);
	const [failure, setFailure] = useState<{ row: string; text: string } | null>(null);
	const saving = useRef(false);

	const act = async (row: string, run: () => Promise<string | null>) => {
		if (saving.current) return;
		saving.current = true;
		setFailure(null);
		try {
			const text = await run();
			if (text) setFailure({ row, text });
		} catch (err) {
			setFailure({ row, text: t("subagentKinds.saveFailed", { error: String((err as Error)?.message ?? err) }) });
		} finally {
			saving.current = false;
			reload();
		}
	};
	const refused = (saved: KindSaved, name: string) => (saved.ok ? null : saved.reason === "problems" ? Object.entries(saved.problems).map(([field, code]) => kindProblemText(t, field as never, code, name)).join(" ") : kindRefusalText(t, saved));
	const remove = async (kind: SubagentKind) => {
		if (!(await confirm({ title: t("subagentKinds.deleteTitle", { name: kind.name }), message: t("subagentKinds.deleteMessage"), confirmLabel: t("subagentKinds.deleteConfirm"), danger: true }))) return;
		setOpen(null);
		await act(kind.id, async () => ((await api.request.removeHarnessSubagentKind({ id: kind.id })).ok ? null : t("subagentKinds.damaged", { file: KINDS_FILE_SHOWN })));
	};
	const edits = open?.edits;
	const add = <button type="button" className={ROLE_BUTTON} onClick={() => setOpen({ start: NEW_KIND })} data-testid="subagent-kind-new">{t("subagentKinds.new")}</button>;
	const ok = list !== "failed" && list?.status === "ok" ? list : null;
	const empty = ok && ok.kinds.length === 0 && ok.unknown.length === 0;
	return (
		<section aria-labelledby={`${id}-title`} data-testid="own-subagents">
			<div className="mb-2 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
				<div className="min-w-0 flex-1 basis-56">
					<h4 id={`${id}-title`} className="text-sm font-semibold text-fg">{t("subagentKinds.title")}</h4>
					<p className="mt-0.5 text-sm text-fg-3 text-pretty">{t("subagentKinds.desc")}</p>
				</div>
				{ok && !empty && add}
			</div>
			{list === null && <p className="text-sm text-fg-3">{t("subagentRoles.loading")}</p>}
			{list !== null && !ok && (
				<div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-edge p-3 text-sm text-danger" data-testid="own-subagents-damaged">
					<p className="min-w-0 flex-1 basis-56 text-pretty [overflow-wrap:anywhere]">{list === "failed" ? t("subagentRoles.loadFailed") : t("subagentKinds.damaged", { file: KINDS_FILE_SHOWN })}</p>
					<button type="button" className={ROLE_BUTTON} onClick={reload}>{t("subagentKinds.retry")}</button>
				</div>
			)}
			{empty && (
				<div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-dashed border-edge p-4" data-testid="own-subagents-empty">
					<div className="min-w-0 flex-1 basis-56">
						<p className="text-sm font-semibold text-fg">{t("subagentKinds.emptyTitle")}</p>
						<p className="mt-0.5 text-xs text-fg-3 text-pretty">{t("subagentKinds.emptyDesc")}</p>
					</div>
					{add}
				</div>
			)}
			{ok && !empty && (
				<ul className="divide-y divide-edge rounded-xl border border-edge">
					{ok.kinds.map((kind) => (
						<li key={kind.id} className="flex min-w-0 flex-col gap-2 p-3" data-testid="own-subagent" data-kind-id={kind.id}>
							<div role="group" aria-labelledby={`${id}-${kind.id}`} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
								<div className="min-w-0 flex-1 basis-56">
									<p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
										<span id={`${id}-${kind.id}`} className="min-w-0 break-words text-sm font-semibold text-fg">{kind.name}</span>
										<span className="shrink-0 rounded-full bg-raised px-2 py-px text-micro text-fg-2">{t(ACCESS_NAME[kind.access])}</span>
									</p>
									<p className="text-xs text-fg-3 text-pretty break-words">{kind.when}</p>
								</div>
								<div className="flex min-w-0 flex-1 basis-80 items-start gap-2">
									<SubagentKindModel
										access={kind.access}
										choice={kind.choice}
										idPrefix={`${id}-${kind.id}`}
										launch={launch}
										settings={settings}
										onChange={(choice) => void act(kind.id, async () => refused(await api.request.saveHarnessSubagentKind({ input: { ...inputOf(kind), choice }, edit: { id: kind.id, revision: kind.revision } }), kind.name))}
									/>
									<button type="button" className={ROLE_BUTTON} aria-label={t("subagentKinds.editLabel", { name: kind.name })} onClick={() => setOpen({ start: inputOf(kind), edits: kind })} data-testid="subagent-kind-edit">{t("subagentKinds.edit")}</button>
								</div>
							</div>
							{failure?.row === kind.id && <p role="alert" className="text-xs text-danger text-pretty">{failure.text}</p>}
						</li>
					))}
					{ok.unknown.map((kind) => (
						<li key={kind.id} className="p-3" data-testid="own-subagent-unknown">
							<p className="break-words text-sm font-semibold text-fg">{kind.name}</p>
							<p className="text-xs text-fg-3 text-pretty">{t("subagentKinds.newer")}</p>
						</li>
					))}
				</ul>
			)}
			{open && (
				<SubagentKindForm
					key={edits?.id ?? `new:${open.start.name}`}
					title={edits ? t("subagentKinds.editTitle", { name: edits.name }) : t("subagentKinds.newTitle")}
					start={open.start}
					existing={!!edits}
					renderModel={(field) => <SubagentKindModel {...field} launch={launch} settings={settings} />}
					onSubmit={async (input) => {
						const saved = await api.request.saveHarnessSubagentKind({ input, ...(edits ? { edit: { id: edits.id, revision: edits.revision } } : {}) });
						if (saved.ok) reload();
						return saved;
					}}
					onClose={() => setOpen(null)}
					actions={edits && ((input) => (
						<>
							<button type="button" className={`${ROLE_BUTTON} text-danger`} onClick={() => void remove(edits)} data-testid="subagent-kind-delete">{t("subagentKinds.delete")}</button>
							<button type="button" className={ROLE_BUTTON} onClick={() => setOpen({ start: { ...input, name: t("subagentKinds.copyName", { name: input.name.trim() }).slice(0, KIND_NAME_MAX).trim() } })} data-testid="subagent-kind-duplicate">{t("subagentKinds.duplicate")}</button>
						</>
					))}
				/>
			)}
		</section>
	);
}
