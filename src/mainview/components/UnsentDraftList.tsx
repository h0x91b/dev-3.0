import { harnessChatId, harnessOwnerTaskId } from "../../shared/harness-chats";
import { getTaskTitle, type Task } from "../../shared/types";
import { type TranslationKey, useT } from "../i18n";
import { type UnsentDraftKind, useUnsentDraftSpots } from "../harness/unsent-drafts";
import type { Route } from "../state";

const KIND_LABEL = {
	text: "update.draftSpotText",
	attachments: "update.draftSpotAttachments",
	stash: "update.draftSpotStash",
} as const satisfies Record<UnsentDraftKind, TranslationKey>;

/**
 * Where this window holds unsent chat input, so a restart held by a forgotten draft can be resolved: each entry opens
 * its task. Read only here, in this page; the host only ever learns that some draft exists.
 */
export default function UnsentDraftList({ tasks, navigate, onOpen }: { tasks: Task[]; navigate: (route: Route) => void; onOpen?: () => void }) {
	const t = useT();
	const spots = useUnsentDraftSpots();
	if (spots.length === 0) return <p className="text-fg-3 text-xs" data-testid="update-drafts-none-here">{t("update.draftsNoneHere")}</p>;
	return (
		<div className="flex flex-col gap-1" data-testid="update-drafts-here">
			<p className="text-fg-3 text-xs">{t("update.draftsHere")}</p>
			<ul className="flex flex-col gap-0.5">
				{spots.map((spot) => {
					const taskId = harnessOwnerTaskId(spot.chatKey);
					const task = tasks.find((each) => each.id === taskId);
					const name = task ? getTaskTitle(task) : t("update.draftUnknownTask");
					const chat = harnessChatId(spot.chatKey) ? t("update.draftAddedChat", { task: name }) : name;
					const label = t(KIND_LABEL[spot.kind], { chat });
					const projectId = spot.projectId;
					return (
						<li key={`${spot.kind}:${spot.chatKey}`}>
							{projectId ? (
								<button
									type="button"
									onClick={() => {
										onOpen?.();
										navigate({ screen: "task", projectId, taskId });
									}}
									className="text-left text-xs text-accent hover:text-accent-emphasis hover:underline transition-colors"
								>
									{label}
								</button>
							) : (
								<span className="text-xs text-fg-2">{label}</span>
							)}
						</li>
					);
				})}
			</ul>
		</div>
	);
}
