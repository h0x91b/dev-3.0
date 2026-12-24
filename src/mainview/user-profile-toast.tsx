import type { UserProfileNotice } from "../shared/user-profile";
import UserProfileNoticeContent, { levelSentence } from "./components/UserProfileNoticeContent";
import type { TFunction } from "./i18n";
import { OPEN_SETTINGS_SECTION_EVENT } from "./state";
import { taskToastContext, toast } from "./toast";

/** An agent changed a knowledge level. The first one ever also explains the profile, so it waits for the user. */
export function showUserProfileToast(notice: UserProfileNotice, t: TFunction): void {
	const source = taskToastContext(notice.taskSeq, notice.projectName, notice.taskTitle);
	const spoken = [
		`${t(notice.previous ? "userProfile.notice.changed" : "userProfile.notice.new")}: ${notice.topic}.`,
		levelSentence(notice, t),
		t(`userProfile.notice.effect.${notice.level}`),
		`${t("userProfile.notice.why")} ${notice.reason}`,
		...(notice.first ? [t("userProfile.notice.first")] : []),
	].join(" ");
	toast.profile(spoken, {
		content: <UserProfileNoticeContent notice={notice} source={source} t={t} />,
		background: true,
		context: source,
		taskId: notice.taskId,
		projectId: notice.projectId,
		durationMs: notice.first ? Number.POSITIVE_INFINITY : 15_000,
		clickLabel: t("userProfile.notice.open"),
		onClick: () => window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, { detail: "profile" })),
	});
}
