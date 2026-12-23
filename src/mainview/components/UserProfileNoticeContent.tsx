import { KNOWLEDGE_LEVELS, type UserProfileNotice } from "../../shared/user-profile";
import type { TFunction } from "../i18n";

/** The profile notification: whose guess, about which topic, where on the scale, and what changes. Personal parts blur on camera. */
export default function UserProfileNoticeContent({ notice, source, t }: { notice: UserProfileNotice; source?: string; t: TFunction }) {
	const { topic, level, previous, reason, first } = notice;
	return (
		<>
			<div className="pr-7 text-xs font-medium text-fg-2">{t(previous ? "userProfile.notice.changed" : "userProfile.notice.new")}</div>
			<div className="streamer-private mt-1 break-words text-base font-semibold leading-snug text-fg">{topic}</div>
			<span className="sr-only">{levelSentence(notice, t)}</span>
			<div aria-hidden="true" data-profile-scale className="mt-3 grid grid-cols-[repeat(3,minmax(max-content,1fr))] gap-1.5 text-xs">
				{KNOWLEDGE_LEVELS.map((step) => (
					<div key={step}>
						<div className={`h-1.5 rounded-full ${step === level ? "bg-profile" : step === previous ? "bg-profile/20 ring-1 ring-inset ring-profile" : "bg-profile/20"}`} />
						<div className={`mt-1.5 ${step === level ? "font-semibold text-profile" : step === previous ? "text-fg-2" : "text-fg-3"}`}>
							{step === level && "● "}{t(`userProfile.level.${step}`)}
							{step === previous && <div className="text-micro text-fg-3">{t("userProfile.notice.before")}</div>}
						</div>
					</div>
				))}
			</div>
			<div className="streamer-private mt-3 text-sm leading-relaxed text-fg">{t(`userProfile.notice.effect.${level}`)}</div>
			<div className="mt-2 break-words text-xs leading-relaxed text-fg-3">{t("userProfile.notice.why")} <span className="streamer-private">{reason}</span></div>
			{first && <div className="mt-3 rounded-lg bg-profile/10 p-3 text-xs leading-relaxed text-fg-2">{t("userProfile.notice.first")}</div>}
			<div className="mt-3 text-xs font-semibold text-profile underline-offset-2 group-hover:underline">{t("userProfile.notice.open")} <span aria-hidden="true">→</span></div>
			{source && <div className="mt-2 truncate text-micro text-fg-3">{t("userProfile.notice.source", { source })}</div>}
		</>
	);
}

export function levelSentence({ level, previous }: UserProfileNotice, t: TFunction): string {
	const name = t(`userProfile.level.${level}`);
	return previous
		? t("userProfile.notice.levelChanged", { level: name, previous: t(`userProfile.level.${previous}`) })
		: t("userProfile.notice.level", { level: name });
}
