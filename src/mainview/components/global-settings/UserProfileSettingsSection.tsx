import { useCallback, useEffect, useState } from "react";
import {
	ANSWER_LENGTHS,
	KNOWLEDGE_LEVELS,
	PROFILE_NOTE_MAX,
	TOPIC_NAME_MAX,
	type AnswerLength,
	type AnswerPreferences,
	type KnowledgeLevel,
	type ProfileTopic,
	type UserProfile,
	type UserProfileEdit,
} from "../../../shared/user-profile";
import { confirm } from "../../confirm";
import { useLocale, type TFunction } from "../../i18n";
import { api } from "../../rpc";
import { toast } from "../../toast";
import { profileEditError } from "../../user-profile-errors";
import Select from "../Select";
import SettingsEntry from "./SettingsEntry";
import SettingsSection from "./SettingsSection";
import WorkKinds from "../WorkKinds";
import SettingsToggle from "./SettingsToggle";

const FIELD = "min-w-0 bg-raised text-fg text-sm rounded-lg px-2.5 py-1.5 border border-edge outline-none focus:border-accent";
const BUTTON = "flex-shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium text-fg-2 hover:text-fg hover:bg-fg/5 focus-visible:ring-1 focus-visible:ring-accent motion-safe:active:scale-[0.96] transition-transform";
const DANGER_BUTTON = `${BUTTON} hover:!text-danger hover:!bg-danger/10`;

type Edit = (edit: UserProfileEdit) => Promise<boolean>;

function useUserProfile(t: TFunction): { profile: UserProfile | null; edit: Edit } {
	const [profile, setProfile] = useState<UserProfile | null>(null);
	useEffect(() => {
		let live = true;
		const onUpdated = (e: Event) => {
			const next = (e as CustomEvent<{ profile?: UserProfile }>).detail?.profile;
			if (next) setProfile(next);
		};
		window.addEventListener("rpc:userProfileUpdated", onUpdated);
		Promise.resolve()
			.then(() => api.request.getUserProfile({}))
			.then((next) => { if (live && next) setProfile(next); })
			.catch((err) => { if (live) toast.error(t("userProfile.loadFailed", { error: String(err) }), { source: "settings" }); });
		return () => {
			live = false;
			window.removeEventListener("rpc:userProfileUpdated", onUpdated);
		};
	}, [t]);
	const edit = useCallback<Edit>(async (change) => {
		try {
			setProfile(await api.request.editUserProfile({ edit: change }));
			return true;
		} catch (err) {
			toast.error(profileEditError(t, err), { source: "settings" });
			return false;
		}
	}, [t]);
	return { profile, edit };
}

/** Topics an agent changed since the last visit: marked for this visit, and seen from now on. */
function useFreshTopics(profile: UserProfile | null, edit: Edit): ReadonlySet<string> {
	const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
	const unseen = (profile?.topics ?? []).filter((topic) => topic.unseen).map((topic) => topic.id).join(" ");
	useEffect(() => {
		if (!unseen) return;
		setFresh((current) => new Set([...current, ...unseen.split(" ")]));
		void edit({ type: "markSeen" });
	}, [unseen, edit]);
	return fresh;
}

function LevelSelect({ t, value, label, onChange }: { t: TFunction; value: KnowledgeLevel; label: string; onChange: (level: KnowledgeLevel) => void }) {
	return (
		<select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as KnowledgeLevel)} className={`${FIELD} w-32 flex-shrink-0`}>
			{KNOWLEDGE_LEVELS.map((level) => <option key={level} value={level}>{t(`userProfile.level.${level}`)}</option>)}
		</select>
	);
}

function provenance(t: TFunction, topic: ProfileTopic, locale: string): string {
	const date = new Date(topic.levelAt).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
	if (topic.setBy === "person") return t("userProfile.byYou", { date });
	const reason = topic.reason ?? "";
	return topic.taskSeq === undefined ? t("userProfile.byAgent", { date, reason }) : t("userProfile.byAgentTask", { date, reason, seq: topic.taskSeq });
}

function TopicRow({ t, topic, others, fresh, edit }: { t: TFunction; topic: ProfileTopic; others: readonly ProfileTopic[]; fresh: boolean; edit: Edit }) {
	const [locale] = useLocale();
	const [draft, setDraft] = useState<string | null>(null);

	async function commitName() {
		const next = draft?.trim();
		if (next && next !== topic.name) await edit({ type: "rename", id: topic.id, name: next });
		setDraft((current) => (current === draft ? null : current));
	}
	async function merge(intoId: string) {
		const into = others.find((other) => other.id === intoId);
		if (!into) return;
		const names = { from: topic.name, into: into.name };
		if (await confirm({ title: t("userProfile.mergeTitle", names), message: t("userProfile.mergeMessage", names), confirmLabel: t("userProfile.mergeConfirm"), personal: true })) {
			await edit({ type: "merge", from: topic.id, into: into.id });
		}
	}
	async function remove() {
		if (await confirm({ title: t("userProfile.deleteTitle", { name: topic.name }), message: t("userProfile.deleteMessage"), confirmLabel: t("userProfile.delete"), danger: true, personal: true })) {
			await edit({ type: "deleteTopic", id: topic.id });
		}
	}

	return (
		<li data-testid="user-profile-topic" className="py-3 first:pt-0">
			<div className="flex flex-wrap items-center gap-2">
				<input
					aria-label={t("userProfile.renameOf", { name: topic.name })}
					value={draft ?? topic.name}
					maxLength={TOPIC_NAME_MAX}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={() => void commitName()}
					onKeyDown={(e) => {
						if (e.key === "Enter") e.currentTarget.blur();
						if (e.key === "Escape") setDraft(null);
					}}
					className={`${FIELD} streamer-private min-w-40 flex-1`}
				/>
				<LevelSelect t={t} value={topic.level} label={t("userProfile.levelOf", { name: topic.name })} onChange={(level) => void edit({ type: "setLevel", id: topic.id, level })} />
				{/* Not a native select: the system draws that list, so streamer mode could not blur the names. */}
				{others.length > 0 && (
					<div className="w-36 flex-shrink-0">
						<Select
							value=""
							options={others.map((other) => ({ value: other.id, label: other.name }))}
							onChange={(id) => void merge(id)}
							placeholder={t("userProfile.merge")}
							ariaLabel={t("userProfile.mergeOf", { name: topic.name })}
							triggerClassName="!bg-raised !px-2.5"
							growList
							privateValues
						/>
					</div>
				)}
				<button type="button" aria-label={t("userProfile.deleteOf", { name: topic.name })} onClick={() => void remove()} className={DANGER_BUTTON}>
					{t("userProfile.delete")}
				</button>
			</div>
			<p className="mt-1.5 text-xs text-fg-3 break-words">
				{fresh && <span className="mr-1.5 rounded bg-accent/15 px-1.5 py-0.5 font-medium text-accent">{t("userProfile.new")}</span>}
				<span className="streamer-private">{provenance(t, topic, locale)}</span>
			</p>
			{topic.suggestion && (
				<div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-accent/10 px-3 py-2">
					<p className="streamer-private min-w-40 flex-1 text-sm text-fg-2 break-words">
						{t("userProfile.suggestion", { level: t(`userProfile.level.${topic.suggestion.level}`), reason: topic.suggestion.reason })}
					</p>
					<button type="button" onClick={() => void edit({ type: "answerSuggestion", id: topic.id, level: topic.suggestion!.level, accept: true })} className={BUTTON}>
						{t("userProfile.suggestionAccept", { level: t(`userProfile.level.${topic.suggestion.level}`) })}
					</button>
					<button type="button" onClick={() => void edit({ type: "answerSuggestion", id: topic.id, level: topic.suggestion!.level, accept: false })} className={BUTTON}>
						{t("userProfile.suggestionKeep", { level: t(`userProfile.level.${topic.level}`) })}
					</button>
				</div>
			)}
		</li>
	);
}

function AddTopic({ t, edit }: { t: TFunction; edit: Edit }) {
	const [name, setName] = useState("");
	const [level, setLevel] = useState<KnowledgeLevel>("working");
	return (
		<form
			className="flex flex-wrap items-center gap-2"
			onSubmit={(e) => {
				e.preventDefault();
				if (name.trim()) void edit({ type: "addTopic", name, level }).then((added) => { if (added) setName(""); });
			}}
		>
			<input
				aria-label={t("userProfile.topicName")}
				placeholder={t("userProfile.topicPlaceholder")}
				value={name}
				maxLength={TOPIC_NAME_MAX}
				onChange={(e) => setName(e.target.value)}
				className={`${FIELD} ${name ? "streamer-private " : ""}min-w-40 flex-1`}
			/>
			<LevelSelect t={t} value={level} label={t("userProfile.levelNew")} onChange={setLevel} />
			<button
				type="submit"
				disabled={!name.trim()}
				className="flex-shrink-0 rounded-lg bg-accent-fill px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-fill-hover disabled:opacity-50 motion-safe:active:scale-[0.96] transition-transform"
			>
				{t("userProfile.add")}
			</button>
		</form>
	);
}

function Preferences({ t, preferences, edit }: { t: TFunction; preferences: AnswerPreferences; edit: Edit }) {
	const [draft, setDraft] = useState<string | null>(null);
	const save = (change: Partial<AnswerPreferences>) => edit({ type: "preferences", preferences: change });
	async function commitNote() {
		if (draft === null) return;
		// A failed save keeps the text on screen.
		if (draft.trim() !== preferences.note && !await save({ note: draft })) return;
		setDraft((current) => (current === draft ? null : current));
	}
	return (
		<div className="space-y-5">
			<div>
				<label htmlFor="user-profile-length" className="mb-2 block text-sm font-semibold text-fg">{t("userProfile.length")}</label>
				<select id="user-profile-length" value={preferences.length} onChange={(e) => void save({ length: e.target.value as AnswerLength })} className={`${FIELD} w-48`}>
					{ANSWER_LENGTHS.map((length) => <option key={length} value={length}>{t(`userProfile.length.${length}`)}</option>)}
				</select>
			</div>
			<div>
				<p className="mb-2 text-sm font-semibold text-fg">{t("userProfile.tables")}</p>
				<SettingsToggle checked={preferences.tables} ariaLabel={t("userProfile.tables")} onLabel={t("settings.on")} offLabel={t("settings.off")} onToggle={() => void save({ tables: !preferences.tables })} />
			</div>
			<div>
				<label htmlFor="user-profile-note" className="block text-sm font-semibold text-fg">{t("userProfile.note")}</label>
				<p id="user-profile-note-desc" className="mb-2 mt-1 text-sm text-fg-3">{t("userProfile.noteDesc")}</p>
				<textarea
					id="user-profile-note"
					aria-describedby="user-profile-note-desc"
					placeholder={t("userProfile.notePlaceholder")}
					value={draft ?? preferences.note}
					maxLength={PROFILE_NOTE_MAX}
					rows={2}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={() => void commitNote()}
					className={`${FIELD} ${(draft ?? preferences.note) ? "streamer-private " : ""}block w-full resize-y`}
				/>
			</div>
		</div>
	);
}

export default function UserProfileSettingsSection({ t }: { t: TFunction }) {
	const { profile, edit } = useUserProfile(t);
	const fresh = useFreshTopics(profile, edit);
	if (!profile) return null;
	const topics = [...profile.topics].sort((a, b) => a.name.localeCompare(b.name));

	async function erase() {
		if (await confirm({ title: t("userProfile.eraseTitle"), message: t("userProfile.eraseMessage"), confirmLabel: t("userProfile.erase"), danger: true })) {
			await edit({ type: "erase" });
		}
	}

	return (
		<>
			<SettingsSection title={t("userProfile.use")} description={t("userProfile.useDesc")} helpTopicId="settings.profile">
				<SettingsEntry anchor="user-profile">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<SettingsToggle checked={profile.enabled} ariaLabel={t("userProfile.use")} onLabel={t("settings.on")} offLabel={t("settings.off")} onToggle={() => void edit({ type: "enable", enabled: !profile.enabled })} />
						<button type="button" onClick={() => void erase()} className={DANGER_BUTTON}>{t("userProfile.erase")}</button>
					</div>
				</SettingsEntry>
				<SettingsEntry anchor="user-profile-answer-labels">
					<p className="text-sm font-semibold text-fg">{t("userProfile.answerLabels")}</p>
					<p className="mb-2 mt-1 text-sm text-fg-3">{t("userProfile.answerLabelsDesc")}</p>
					<SettingsToggle checked={profile.answerLabels !== false} ariaLabel={t("userProfile.answerLabels")} onLabel={t("settings.on")} offLabel={t("settings.off")} onToggle={() => void edit({ type: "answerLabels", shown: profile.answerLabels === false })} />
				</SettingsEntry>
			</SettingsSection>
			<SettingsSection title={t("userProfile.topics")} description={t("userProfile.topicsDesc")}>
				<SettingsEntry anchor="user-profile-topics">
					<p className="mb-3 text-xs text-fg-3">{t("userProfile.levelsHint")}</p>
					<AddTopic t={t} edit={edit} />
					{topics.length === 0 ? (
						<p className="mt-4 text-sm text-fg-3">{t("userProfile.empty")}</p>
					) : (
						<ul className="mt-5 divide-y divide-edge/50">
							{topics.map((topic) => (
								<TopicRow key={topic.id} t={t} topic={topic} others={topics.filter((other) => other.id !== topic.id)} fresh={fresh.has(topic.id)} edit={edit} />
							))}
						</ul>
					)}
				</SettingsEntry>
			</SettingsSection>
			<SettingsSection title={t("userProfile.answers")} description={t("userProfile.answersDesc")}>
				<SettingsEntry anchor="user-profile-answers">
					<div className="mb-5">
						<p id="user-profile-work" className="text-sm font-semibold text-fg">{t("workQuestion.title")}</p>
						<p className="mb-2 mt-1 text-sm text-fg-3">{t("workQuestion.settingsDesc")}</p>
						<WorkKinds value={profile.work ?? []} onChange={(work) => void edit({ type: "work", work })} labelledBy="user-profile-work" />
					</div>
					<Preferences t={t} preferences={profile.preferences} edit={edit} />
				</SettingsEntry>
			</SettingsSection>
		</>
	);
}
