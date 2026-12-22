import type { UserProfileNotice } from "../shared/user-profile";
import type { TFunction } from "./i18n";
import { OPEN_SETTINGS_SECTION_EVENT } from "./state";
import { toast } from "./toast";

/** An agent changed a knowledge level. The first one ever also explains the profile, so it waits for the user. */
export function showUserProfileToast(notice: UserProfileNotice, t: TFunction): void {
	const message = t("userProfile.notice", { topic: notice.topic, level: t(`userProfile.level.${notice.level}`), reason: notice.reason });
	toast.profile(notice.first ? `${message}\n\n${t("userProfile.noticeFirst")}` : message, {
		taskId: notice.taskId,
		projectId: notice.projectId,
		durationMs: notice.first ? Number.POSITIVE_INFINITY : 10_000,
		clickLabel: t("userProfile.noticeOpen"),
		onClick: () => window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, { detail: "profile" })),
	});
}
