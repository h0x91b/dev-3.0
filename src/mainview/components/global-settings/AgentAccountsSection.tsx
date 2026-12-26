import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type {
	AgentAccount,
	AgentAccountIdentity,
	AgentAccountKind,
	AgentAccountsState,
	AgentApiProfileInfo,
	ClaudeModelSlot,
	ClaudeSlotModel,
	ClaudeSlotModels,
} from "../../../shared/agent-accounts";
import type { AccountLoginState, RoutableAccountKind } from "../../../shared/agent-accounts";
import { ACCOUNT_LOGIN_STARTED_MESSAGE, ACTIVE_LOGIN_PHASES, AGENT_ACCOUNT_KINDS, AUTO_ACCOUNT_ID, CLAUDE_MODEL_SLOTS, codexWorkspaceIdNeeded, isAccountLoginRefusal, isAgentDirAccountKind, isRoutableAccountKind, managedCodexTwin, shortClaudeConfigDir, shortCodexWorkspaceId } from "../../../shared/agent-accounts";
import { api, isElectrobun } from "../../rpc";
import AccountLoginModal, { AGENT_NAMES, loginPhaseTitle } from "./AccountLoginModal";
import { confirm } from "../../confirm";
import { toast } from "../../toast";
import BedrockAccountsBlock from "./BedrockAccountsBlock";
import HarnessAccountsBlock from "./HarnessAccountsBlock";
import type { CodingAgent } from "../../../shared/types";
import type { TFunction } from "../../i18n";
import { AGENT_ACCOUNTS_CHANGED_EVENT, notifyAgentAccountsChanged, usePinnedClaudeLogins } from "../AgentAccountIndicator";
import Tooltip from "../Tooltip";
import { ToggleSwitch } from "../project-settings/fields";
import { exclusionKey } from "../../../shared/account-routing";
import { autoRowEarned } from "../auto-account-ui";
import SettingsEntry from "./SettingsEntry";
import SettingsSection from "./SettingsSection";

function isLoginAlreadyStarted(err: unknown): boolean {
	return (err instanceof Error ? err.message : String(err)).includes(ACCOUNT_LOGIN_STARTED_MESSAGE);
}

/** Small "(i)" info glyph with a two-tier tooltip (label headline + detail),
 *  matching the Tooltip style used across the app. */
function FieldHint({ label, body }: { label: string; body: string }) {
	return (
		<Tooltip content={label} detail={body}>
			<span
				tabIndex={0}
				role="img"
				aria-label={body}
				className="text-fg-muted hover:text-fg-2 cursor-help text-micro leading-none shrink-0 outline-none focus-visible:text-accent"
				style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
			>
				{""}
			</span>
		</Tooltip>
	);
}

/** Field caption + its (i) hint on one line. */
function HintLabel({ text, body }: { text: string; body: string }) {
	return (
		<span className="flex items-center gap-1 text-fg-3 text-xs">
			{text}
			<FieldHint label={text} body={body} />
		</span>
	);
}

function IdentityBadges({
	identity,
	hideEmail,
	kind,
	showWorkspaceId,
	t,
}: {
	identity: AgentAccountIdentity | null;
	hideEmail?: string;
	kind: AgentAccountKind;
	/** A Codex workspace without a name shows its id only when this is true. */
	showWorkspaceId?: boolean;
	t: TFunction;
}) {
	if (!identity) return null;
	const workspaceId = kind === "codex" && showWorkspaceId ? shortCodexWorkspaceId(identity) : null;
	const workspace = kind === "codex" ? identity.organization ?? workspaceId : null;
	return (
		<>
			{identity.email && identity.email !== hideEmail ? (
				<span className="text-fg-3 text-xs font-mono truncate streamer-private">{identity.email}</span>
			) : null}
			{kind !== "codex" && identity.organization ? (
				<span className="text-fg-muted text-xs truncate streamer-private">{identity.organization}</span>
			) : null}
			{workspace ? (
				<span
					title={t("settings.accountsWorkspaceHint", { id: workspace })}
					className={`text-fg-3 text-micro px-1.5 py-0.5 bg-raised rounded max-w-full truncate streamer-private ${
						identity.organization ? "" : "font-mono"
					}`}
				>
					{t("settings.accountsWorkspace", { id: workspace })}
				</span>
			) : null}
			{identity.planLabel ? (
				<span className="text-accent text-xs px-1.5 py-0.5 bg-accent/10 rounded shrink-0">
					{identity.planLabel}
				</span>
			) : null}
		</>
	);
}

function apiBadgeHost(baseUrl: string | null): string | null {
	if (!baseUrl) return null;
	try {
		return new URL(baseUrl).host;
	} catch {
		return baseUrl;
	}
}

/** Account-row badges for an API profile: just the API chip + endpoint host.
 *  The per-slot model overrides are intentionally NOT shown here — they are long
 *  and belong in the edit form, not the compact row. */
function ApiProfileBadges({ api }: { api: AgentApiProfileInfo }) {
	const host = apiBadgeHost(api.baseUrl);
	return (
		<>
			<span className="text-warning-strong text-xs px-1.5 py-0.5 bg-warning/10 rounded shrink-0">API</span>
			{host ? <span className="text-fg-3 text-xs font-mono truncate streamer-private">{host}</span> : null}
		</>
	);
}

/** The per-login "Auto" switch: off keeps Auto from ever picking this login, in any project. */
function AutoExclusionSwitch({ included, onToggle, label, t }: { included: boolean; onToggle: () => void; label: string; t: TFunction }) {
	return (
		// A row may itself be a radio: keep the switch's click and Space from choosing it.
		<span
			className="flex items-center gap-1.5 pr-1"
			onClick={(event) => event.stopPropagation()}
			onKeyDown={(event) => event.stopPropagation()}
			title={t("settings.accountsAutoSwitchHint")}
		>
			<span className="text-fg-3 text-xs">{t("settings.accountsAutoSwitch")}</span>
			<ToggleSwitch size="sm" checked={included} ariaLabel={t("settings.accountsAutoSwitchFor", { label })} onToggle={onToggle} />
		</span>
	);
}

function AccountRow({
	kind,
	label,
	identity,
	api,
	isActive,
	onActivate,
	onRename,
	onEditApi,
	onRemove,
	env,
	envKeys,
	note,
	labelPublic,
	autoSwitch,
	showWorkspaceId,
	onSignIn,
	signInDisabled,
	t,
}: {
	kind: AgentAccountKind;
	label: string;
	identity: AgentAccountIdentity | null;
	api?: AgentApiProfileInfo | null;
	isActive: boolean;
	onActivate?: () => void;
	onRename?: (label: string) => void;
	/** API profiles edit the whole form instead of an inline label rename. */
	onEditApi?: () => void;
	onRemove?: () => void;
	/** Managed non-API accounts: the "Env" button that opens the account's variables editor. */
	env?: { open: boolean; buttonId: string; editorId: string; onToggle: () => void };
	/** Names (never values) of the account's extra env vars. */
	envKeys?: string[];
	/** Muted text after the identity, e.g. "Not signed in" on an empty default login. */
	note?: string | null;
	/** The label names no identity ("Auto (balanced)"), so streamer mode shows it. */
	labelPublic?: boolean;
	/** Whether Auto may pick this login; absent where Auto has nothing to balance. */
	autoSwitch?: { included: boolean; onToggle: () => void };
	/** Codex: another login shares this email, so show the workspace id. */
	showWorkspaceId?: boolean;
	/** agy: run the sign-in again for this account. */
	onSignIn?: () => void;
	signInDisabled?: boolean;
	t: TFunction;
}) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(label);

	function commitRename() {
		setEditing(false);
		const trimmed = draft.trim();
		if (trimmed && trimmed !== label) onRename?.(trimmed);
		else setDraft(label);
	}

	return (
		<div
			className={`flex flex-wrap items-center gap-2.5 px-3 py-2 bg-glass-card border rounded-lg transition-colors ${
				isActive ? "border-accent/50" : "border-edge"
			} ${onActivate && !isActive ? "cursor-pointer hover:bg-elevated-hover" : ""}`}
			role="radio"
			aria-checked={isActive}
			// One tab stop for the group (the checked row); the rest come in via the arrows.
			tabIndex={isActive ? 0 : -1}
			onClick={onActivate}
			onKeyDown={(event) => {
				// Keys from the row's own buttons (rename, Edit, Remove) are theirs, not the radio's.
				if (event.target !== event.currentTarget) return;
				if (event.key === "Enter" || event.key === " ") {
					if (onActivate) {
						event.preventDefault();
						onActivate();
					}
					return;
				}
				if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
				event.preventDefault();
				const radios = Array.from(
					event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [],
				);
				if (!radios.length) return;
				const idx = radios.indexOf(event.currentTarget);
				const next = radios[(idx + (event.key === "ArrowDown" ? 1 : -1) + radios.length) % radios.length];
				next?.focus();
			}}
		>
			<span
				aria-hidden
				className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 ${
					isActive ? "border-accent bg-accent" : "border-fg-muted/50"
				}`}
			/>
			<div className="basis-40 min-w-0 flex-1 flex flex-wrap items-center gap-2">
				{editing ? (
					<input
						type="text"
						value={draft}
						autoFocus
						onChange={(event) => setDraft(event.target.value)}
						onClick={(event) => event.stopPropagation()}
						onBlur={commitRename}
						onKeyDown={(event) => {
							event.stopPropagation();
							if (event.key === "Enter") commitRename();
							if (event.key === "Escape") {
								setDraft(label);
								setEditing(false);
							}
						}}
						className="flex-none w-48 max-w-full px-2 py-0.5 bg-base border border-edge rounded text-fg text-sm outline-none focus:border-accent/40"
					/>
				) : (
					<span className={`text-fg text-sm font-medium truncate ${labelPublic ? "" : "streamer-private"}`}>{label}</span>
				)}
				{onRename && !editing ? (
					<button
						type="button"
						onClick={(event) => {
							event.stopPropagation();
							setDraft(label);
							setEditing(true);
						}}
						className="p-1 rounded text-fg-3 hover:text-fg hover:bg-elevated-hover transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] shrink-0"
						title={t("settings.accountsRename")}
						aria-label={t("settings.accountsRenameFor", { label })}
					>
						<svg aria-hidden className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
							<path d="M12 20h9" />
							<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
						</svg>
					</button>
				) : null}
				{api ? (
					<ApiProfileBadges api={api} />
				) : (
					<IdentityBadges identity={identity} hideEmail={label} kind={kind} showWorkspaceId={showWorkspaceId} t={t} />
				)}
				{envKeys?.length ? (
					<span
						title={envKeys.join(", ")}
						className="text-fg-3 text-micro px-1.5 py-0.5 bg-raised rounded font-mono max-w-full truncate"
					>
						{envKeys.join(", ")}
					</span>
				) : null}
				{note ? <span className="text-fg-muted text-xs">{note}</span> : null}
				{autoSwitch && !autoSwitch.included ? (
					<span className="text-fg-muted text-xs">{t("settings.accountsAutoSkipped")}</span>
				) : null}
			</div>
			<div className="ml-auto flex items-center justify-end gap-1 shrink-0">
				{autoSwitch ? <AutoExclusionSwitch {...autoSwitch} label={label} t={t} /> : null}
				{isActive ? (
					<span className="text-success text-xs px-1.5 py-0.5 bg-success/15 rounded shrink-0">
						{t("settings.accountsActive")}
					</span>
				) : null}
				{onSignIn ? (
					<button
						type="button"
						onClick={(event) => {
							event.stopPropagation();
							onSignIn();
						}}
						className="text-accent hover:text-accent-emphasis text-xs hover:bg-elevated-hover px-1.5 py-0.5 rounded transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] shrink-0 disabled:opacity-50"
						disabled={signInDisabled}
						aria-label={t("settings.accountsSignInAgainFor", { label })}
					>
						{t("settings.accountsSignInAgain")}
					</button>
				) : null}
				{onEditApi ? (
					<button
						type="button"
						onClick={(event) => {
							event.stopPropagation();
							onEditApi();
						}}
						className="text-accent hover:text-accent-emphasis text-xs hover:bg-elevated-hover px-1.5 py-0.5 rounded transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] shrink-0"
						title={t("settings.accountsEditApi")}
						aria-label={t("settings.accountsEditApiFor", { label })}
					>
						{t("settings.accountsEditApiShort")}
					</button>
				) : null}
				{env ? (
					<button
						type="button"
						id={env.buttonId}
						onClick={(event) => {
							event.stopPropagation();
							env.onToggle();
						}}
						className="text-accent hover:text-accent-emphasis text-xs hover:bg-elevated-hover px-1.5 py-0.5 rounded transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] shrink-0"
						title={t("settings.accountsEnv")}
						aria-label={t("settings.accountsEnvFor", { label })}
						aria-expanded={env.open}
						aria-controls={env.editorId}
					>
						{t("settings.accountsEnvShort")}
					</button>
				) : null}
				{onRemove ? (
					<button
						type="button"
						onClick={(event) => {
							event.stopPropagation();
							onRemove();
						}}
						className="text-danger text-xs hover:bg-danger/10 px-1.5 py-0.5 rounded transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] shrink-0"
						aria-label={t("settings.accountsRemoveFor", { label })}
					>
						{t("settings.accountsRemove")}
					</button>
				) : null}
			</div>
		</div>
	);
}

interface ApiSlotDraft {
	id: string;
	name: string;
	description: string;
}

interface ApiFormDraft {
	label: string;
	baseUrl: string;
	apiKey: string;
	/** Master override: one model id for every slot (disables the per-slot boxes). */
	model: string;
	slots: Record<ClaudeModelSlot, ApiSlotDraft>;
	envText: string;
}

const SLOT_LABELS: Record<ClaudeModelSlot, string> = { opus: "Opus", sonnet: "Sonnet", haiku: "Haiku", fable: "Fable" };
const SLOT_DEFAULT_DESCRIPTION: Record<ClaudeModelSlot, string> = {
	opus: "Override Opus",
	sonnet: "Override Sonnet",
	haiku: "Override Haiku",
	fable: "Override Fable",
};
/** Example provider slugs shown as placeholders — a big model for Opus/Sonnet,
 *  a cheap/fast one for Haiku/Fable — so the "provider/model" format is obvious. */
const SLOT_ID_PLACEHOLDER: Record<ClaudeModelSlot, string> = {
	opus: "z-ai/glm-5.2",
	sonnet: "deepseek/deepseek-v4-pro",
	haiku: "deepseek/deepseek-v4-flash",
	fable: "z-ai/glm-5.2",
};

/** Display name derived from a model id: the part after the last "/"
 *  (`deepseek/deepseek-v4-flash` → `deepseek-v4-flash`). */
function lastModelSegment(id: string): string {
	return id.trim().split("/").pop()?.trim() ?? "";
}

function emptySlots(): Record<ClaudeModelSlot, ApiSlotDraft> {
	const slots = {} as Record<ClaudeModelSlot, ApiSlotDraft>;
	for (const slot of CLAUDE_MODEL_SLOTS) {
		slots[slot] = { id: "", name: "", description: SLOT_DEFAULT_DESCRIPTION[slot] };
	}
	return slots;
}

function slotsFromModels(models: ClaudeSlotModels): Record<ClaudeModelSlot, ApiSlotDraft> {
	const slots = emptySlots();
	for (const slot of CLAUDE_MODEL_SLOTS) {
		const m = models[slot];
		if (m) slots[slot] = { id: m.id, name: m.name ?? "", description: m.description ?? SLOT_DEFAULT_DESCRIPTION[slot] };
	}
	return slots;
}

/** Only slots with a non-empty id become overrides; name/description are optional. */
function slotsToPayload(slots: Record<ClaudeModelSlot, ApiSlotDraft>): ClaudeSlotModels {
	const out: ClaudeSlotModels = {};
	for (const slot of CLAUDE_MODEL_SLOTS) {
		const id = slots[slot].id.trim();
		if (!id) continue;
		const entry: ClaudeSlotModel = { id };
		if (slots[slot].name.trim()) entry.name = slots[slot].name.trim();
		if (slots[slot].description.trim()) entry.description = slots[slot].description.trim();
		out[slot] = entry;
	}
	return out;
}

const EMPTY_API_FORM: ApiFormDraft = { label: "", baseUrl: "", apiKey: "", model: "", slots: emptySlots(), envText: "" };

const envButtonId = (kind: AgentAccountKind, accountId: string) => `account-env-button-${kind}-${accountId}`;
const envEditorId = (kind: AgentAccountKind, accountId: string) => `account-env-editor-${kind}-${accountId}`;

const API_INPUT_CLASS =
	"w-full px-2 py-1.5 bg-elevated border border-edge rounded text-fg text-xs font-mono outline-none focus:border-accent/40 placeholder:text-fg-muted/60 disabled:opacity-50";

function SlotOverrideCard({
	slot,
	draft,
	disabled,
	onChange,
	t,
}: {
	slot: ClaudeModelSlot;
	draft: ApiSlotDraft;
	disabled: boolean;
	onChange: (draft: ApiSlotDraft) => void;
	t: TFunction;
}) {
	return (
		<div className={`bg-elevated/40 border border-edge rounded-lg p-2 space-y-1.5 ${disabled ? "opacity-50" : ""}`}>
			<span className="flex items-center gap-1 text-fg-2 text-xs font-semibold">
				{SLOT_LABELS[slot]}
				<FieldHint label={SLOT_LABELS[slot]} body={t("settings.accountsApiSlotIdHint")} />
			</span>
			<input
				type="text"
				value={draft.id}
				placeholder={SLOT_ID_PLACEHOLDER[slot]}
				disabled={disabled}
				onChange={(event) => {
					const id = event.target.value;
					// Auto-fill the display name from the id's last "/" segment, but stop
					// once the user has typed a custom name (name diverged from the derived one).
					const following = !draft.name || draft.name === lastModelSegment(draft.id);
					onChange({ ...draft, id, name: following ? lastModelSegment(id) : draft.name });
				}}
				className={API_INPUT_CLASS}
			/>
			<div className="grid grid-cols-1 [@container_(min-width:34rem)]:grid-cols-2 gap-1.5">
				<input
					type="text"
					value={draft.name}
					placeholder={lastModelSegment(SLOT_ID_PLACEHOLDER[slot])}
					disabled={disabled}
					onChange={(event) => onChange({ ...draft, name: event.target.value })}
					className={API_INPUT_CLASS}
				/>
				<input
					type="text"
					value={draft.description}
					placeholder={t("settings.accountsApiSlotDescription")}
					disabled={disabled}
					onChange={(event) => onChange({ ...draft, description: event.target.value })}
					className={API_INPUT_CLASS}
				/>
			</div>
		</div>
	);
}

function ApiProfileFormCard({
	draft,
	saving,
	editing,
	onChange,
	onSave,
	onCancel,
	t,
}: {
	draft: ApiFormDraft;
	saving: boolean;
	/** true when editing an existing profile (vs. creating a new one). */
	editing: boolean;
	onChange: (draft: ApiFormDraft) => void;
	onSave: () => void;
	onCancel: () => void;
	t: TFunction;
}) {
	const [showKey, setShowKey] = useState(false);
	const canSave = !saving && !!(draft.baseUrl.trim() || draft.apiKey.trim() || draft.envText.trim());
	const masterActive = !!draft.model.trim();

	function field(label: string, key: "label" | "baseUrl", placeholder: string, hintBody: string) {
		return (
			<label className="block space-y-1">
				<HintLabel text={label} body={hintBody} />
				<input
					type="text"
					value={draft[key]}
					placeholder={placeholder}
					onChange={(event) => onChange({ ...draft, [key]: event.target.value })}
					className={API_INPUT_CLASS}
				/>
			</label>
		);
	}

	return (
		<div className="bg-base border border-accent/30 rounded-lg p-3 space-y-2.5 [container-type:inline-size]">
			<p className="text-fg-2 text-xs">{t("settings.accountsApiHint")}</p>
			{field(t("settings.accountsApiLabel"), "label", "OpenRouter", t("settings.accountsApiLabelHint"))}
			{field(t("settings.accountsApiBaseUrl"), "baseUrl", "https://openrouter.ai/api", t("settings.accountsApiBaseUrlHint"))}
			<label className="block space-y-1">
				<HintLabel text={t("settings.accountsApiKey")} body={t("settings.accountsApiKeyHintDetail")} />
				<div className="relative">
					<input
						type={showKey ? "text" : "password"}
						value={draft.apiKey}
						placeholder="sk-ant-…"
						onChange={(event) => onChange({ ...draft, apiKey: event.target.value })}
						className={`${API_INPUT_CLASS} pr-9`}
					/>
					<button
						type="button"
						onClick={() => setShowKey((v) => !v)}
						className="absolute inset-y-0 right-0 flex items-center px-2.5 text-fg-muted hover:text-fg transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]"
						title={showKey ? t("settings.accountsApiKeyHide") : t("settings.accountsApiKeyShow")}
						aria-label={showKey ? t("settings.accountsApiKeyHide") : t("settings.accountsApiKeyShow")}
					>
						<span className="text-sm-plus leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>
							{showKey ? "" : ""}
						</span>
					</button>
				</div>
			</label>
			<label className="block space-y-1">
				<HintLabel text={t("settings.accountsApiModelMaster")} body={t("settings.accountsApiModelMasterHint")} />
				<input
					type="text"
					value={draft.model}
					placeholder="z-ai/glm-5.2"
					onChange={(event) => onChange({ ...draft, model: event.target.value })}
					className={API_INPUT_CLASS}
				/>
			</label>
			<div className="space-y-1.5">
				<HintLabel
					text={masterActive ? t("settings.accountsApiSlotsDisabled") : t("settings.accountsApiSlotsTitle")}
					body={t("settings.accountsApiSlotsHint")}
				/>
				<div className="grid grid-cols-1 [@container_(min-width:34rem)]:grid-cols-2 gap-1.5">
					{CLAUDE_MODEL_SLOTS.map((slot) => (
						<SlotOverrideCard
							key={slot}
							slot={slot}
							draft={draft.slots[slot]}
							disabled={masterActive}
							onChange={(slotDraft) => onChange({ ...draft, slots: { ...draft.slots, [slot]: slotDraft } })}
							t={t}
						/>
					))}
				</div>
			</div>
			<label className="block space-y-1">
				<HintLabel text={t("settings.accountsApiEnv")} body={t("settings.accountsApiEnvHint")} />
				<textarea
					value={draft.envText}
					placeholder={"CLAUDE_CODE_USE_BEDROCK=1\nAWS_REGION=us-east-1"}
					rows={3}
					onChange={(event) => onChange({ ...draft, envText: event.target.value })}
					className={`${API_INPUT_CLASS} resize-y`}
				/>
			</label>
			<div className="flex items-center gap-2">
				<button
					type="button"
					onClick={onSave}
					disabled={!canSave}
					className="px-3 py-1.5 rounded-lg bg-accent-fill text-white text-xs font-medium hover:bg-accent-fill-hover disabled:opacity-50 transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]"
				>
					{editing ? t("settings.accountsApiSave") : t("settings.accountsApiCreate")}
				</button>
				<button
					type="button"
					onClick={onCancel}
					disabled={saving}
					className="px-3 py-1.5 rounded-lg text-fg-3 text-xs hover:text-fg hover:bg-elevated transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] disabled:opacity-50"
				>
					{t("settings.accountsCancelAdd")}
				</button>
			</div>
		</div>
	);
}

/** Inline editor for a managed account's extra env vars (KEY=value lines). Values are fetched on open only. */
function AccountEnvEditor({
	id,
	kind,
	accountId,
	label,
	onClose,
	onSaved,
	t,
}: {
	id: string;
	kind: AgentAccountKind;
	accountId: string;
	label: string;
	onClose: () => void;
	onSaved: () => void;
	t: TFunction;
}) {
	const [text, setText] = useState("");
	const [saved, setSaved] = useState("");
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const areaRef = useRef<HTMLTextAreaElement>(null);
	const wrapperRef = useRef<HTMLDivElement>(null);
	const mountedRef = useRef(true);
	const canSave = !loading && !saving && text !== saved;

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	// Keeps Escape inside the editor while the textarea is still disabled.
	useEffect(() => {
		wrapperRef.current?.focus();
	}, []);

	useEffect(() => {
		let live = true;
		api.request
			.getAgentAccountEnv({ kind, accountId })
			.then(({ envText }) => {
				if (!live) return;
				setText(envText);
				setSaved(envText);
				setLoading(false);
			})
			.catch((err) => {
				if (!live) return;
				toast.error(err instanceof Error ? err.message : String(err), { source: "settings" });
				onClose();
			});
		return () => {
			live = false;
		};
	}, [kind, accountId]);

	useEffect(() => {
		const area = areaRef.current;
		if (loading || !area) return;
		area.focus();
		area.setSelectionRange(area.value.length, area.value.length);
	}, [loading]);

	// Disabling the field while saving drops focus; a failed save brings it back.
	useEffect(() => {
		if (error && !saving) areaRef.current?.focus();
	}, [error, saving]);

	async function save() {
		if (!canSave) return;
		setSaving(true);
		try {
			await api.request.setAgentAccountEnv({ kind, accountId, envText: text });
			onSaved();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			// The editor closed while the save was in flight: no field is left to show the error.
			if (!mountedRef.current) {
				toast.error(t("settings.accountsEnvSaveFailed", { label, error: message }), { source: "settings" });
				return;
			}
			setError(message);
			setSaving(false);
		}
	}

	return (
		<div
			id={id}
			ref={wrapperRef}
			tabIndex={-1}
			onKeyDown={(event) => {
				if (event.key !== "Escape") return;
				event.preventDefault();
				event.stopPropagation();
				if (!saving) onClose();
			}}
			className="bg-base border border-accent/30 rounded-lg p-3 space-y-2.5 outline-none"
		>
			<label className="block space-y-1">
				<HintLabel text={t("settings.accountsEnv")} body={t("settings.accountsEnvHint")} />
				<textarea
					ref={areaRef}
					value={text}
					rows={4}
					placeholder="MY_VAR=value"
					spellCheck={false}
					autoComplete="off"
					disabled={loading || saving}
					onChange={(event) => {
						setText(event.target.value);
						setError(null);
					}}
					onKeyDown={(event) => {
						if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
							event.preventDefault();
							void save();
						}
					}}
					className={`${API_INPUT_CLASS} resize-y streamer-private`}
				/>
			</label>
			{error ? (
				<p role="alert" className="text-danger text-xs">
					{error}
				</p>
			) : null}
			<div className="flex items-center gap-2">
				<button
					type="button"
					onClick={() => void save()}
					disabled={!canSave}
					className="px-3 py-1.5 rounded-lg bg-accent-fill text-white text-xs font-medium hover:bg-accent-fill-hover disabled:opacity-50 transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]"
				>
					{t("settings.accountsApiSave")}
				</button>
				<button
					type="button"
					onClick={onClose}
					disabled={saving}
					className="px-3 py-1.5 rounded-lg text-fg-3 text-xs hover:text-fg hover:bg-elevated transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] disabled:opacity-50"
				>
					{t("settings.accountsCancelAdd")}
				</button>
			</div>
		</div>
	);
}

/** Only the account's name is private in streamer mode; the sentence around it stays readable. */
function ReloginRunningText({ label, t }: { label: string; t: TFunction }) {
	const [before, after] = t("settings.accountLoginRowRelogin", { label: "\u0000" }).split("\u0000");
	return (
		<>
			{before}
			<span className="streamer-private">{label}</span>
			{after}
		</>
	);
}

/** A sign-in the modal no longer shows: it is still running (or finished) on the host. */
function LoginInProgressRow({ login, reloginLabel, onOpen, onCancel, t }: { login: AccountLoginState; reloginLabel: string | null; onOpen: () => void; onCancel: () => void; t: TFunction }) {
	const done = login.phase === "succeeded" || login.phase === "added-unsigned";
	const attention = login.phase === "failed" || login.phase === "expired" || login.phase === "exited" || login.phase === "missing-executable";
	const idle = login.phase === "ready";
	return (
		<div className="flex flex-wrap items-center gap-2.5 px-3 py-2 rounded-lg bg-accent/10" data-testid={`account-login-row-${login.kind}`}>
			<span
				aria-hidden
				className={`w-2 h-2 rounded-full shrink-0 ${done ? "bg-success" : attention ? "bg-warning" : idle ? "bg-fg-muted" : "bg-accent motion-safe:animate-pulse"}`}
			/>
			<span className="text-fg-2 text-sm flex-1 min-w-0">
				{login.phase === "added-unsigned" || idle
					? loginPhaseTitle(login, !isElectrobun, t)
					: done
					? t("settings.accountLoginRowDone")
					: attention
						? loginPhaseTitle(login, !isElectrobun, t)
						: reloginLabel !== null
							? <ReloginRunningText label={reloginLabel} t={t} />
							: t("settings.accountLoginRowRunning")}
			</span>
			<button
				type="button"
				onClick={onOpen}
				className="px-2.5 py-1 text-accent text-xs font-medium hover:bg-accent/10 rounded-lg transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]"
			>
				{t("settings.accountLoginRowOpen")}
			</button>
			{done ? null : (
				<button
					type="button"
					onClick={onCancel}
					className="px-2.5 py-1 text-fg-3 text-xs hover:text-fg hover:bg-elevated rounded-lg transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]"
				>
					{/* Same verb as the modal: a failed or expired sign-in has nothing left to cancel. */}
					{t(login.phase === "failed" || login.phase === "expired" ? "settings.accountLoginClose" : "settings.accountLoginCancel")}
				</button>
			)}
		</div>
	);
}

export default function AgentAccountsSection({ t, ownHarness = false, agents, onAgentsChange }: {
	t: TFunction;
	ownHarness?: boolean;
	agents: CodingAgent[];
	onAgentsChange: (agents: CodingAgent[]) => void;
}) {
	const [state, setState] = useState<AgentAccountsState | null>(null);
	const pinnedLogins = usePinnedClaudeLogins();
	const [logins, setLogins] = useState<Record<AgentAccountKind, AccountLoginState | null>>({ claude: null, codex: null, omp: null, pi: null, agy: null });
	// Which sign-in is on screen; hiding the modal leaves the login running on the host.
	const [shownLogin, setShownLogin] = useState<AgentAccountKind | null>(null);
	const [loginBusy, setLoginBusy] = useState(false);
	const loginsRef = useRef(logins);
	loginsRef.current = logins;
	const [apiForm, setApiForm] = useState<ApiFormDraft | null>(null);
	// null → the form creates a new profile; set → it edits this existing one.
	const [apiEdit, setApiEdit] = useState<{ id: string } | null>(null);
	const [apiSaving, setApiSaving] = useState(false);
	// One env editor open at a time, across every agent block.
	const [envEditor, setEnvEditor] = useState<{ kind: AgentAccountKind; accountId: string; token: number } | null>(null);
	const envEditorTokens = useRef(0);
	const [busy, setBusy] = useState(false);

	const reload = useCallback(() => {
		api.request.listAgentAccounts().then(setState).catch(() => {});
	}, []);

	useEffect(() => {
		// A sign-in outlives this screen (another window, a reload, a hidden modal) — pick it back up.
		for (const kind of AGENT_ACCOUNT_KINDS) {
			api.request.getAccountLogin({ kind })
				.then((login) => setLogins((prev) => ({ ...prev, [kind]: login })))
				.catch(() => {});
		}
		function onLoginChanged(e: Event) {
			const { kind, state: login } = (e as CustomEvent<{ kind: AgentAccountKind; state: AccountLoginState | null }>).detail;
			setLogins((prev) => ({ ...prev, [kind]: login }));
			if (login?.phase === "succeeded" || login?.phase === "added-unsigned") {
				reload();
				notifyAgentAccountsChanged();
			}
		}
		window.addEventListener("rpc:accountLoginChanged", onLoginChanged);
		return () => window.removeEventListener("rpc:accountLoginChanged", onLoginChanged);
	}, []);

	useEffect(() => {
		reload();
		// Stay in sync with switches made from the launch picker's account popover
		// (AgentAccountIndicator) while this section is on screen.
		window.addEventListener(AGENT_ACCOUNTS_CHANGED_EVENT, reload);
		return () => window.removeEventListener(AGENT_ACCOUNTS_CHANGED_EVENT, reload);
	}, [reload]);

	const run = useCallback(
		async (action: () => Promise<unknown>) => {
			setBusy(true);
			try {
				await action();
			} catch (err) {
				toast.error(err instanceof Error ? err.message : String(err), { source: "settings" });
			} finally {
				setBusy(false);
				reload();
				notifyAgentAccountsChanged();
			}
		},
		[reload],
	);

	const handleImport = useCallback(
		(kind: AgentAccountKind) => run(() => api.request.importAgentAccount({ kind })),
		[run],
	);

	const handleStartAdd = useCallback(async (kind: AgentAccountKind, accountId?: string) => {
		const agent = AGENT_NAMES[kind];
		const claude = kind === "claude";
		const options = {
			title: t("settings.accountAddChoiceTitle", { agent }),
			message: t(claude ? "settings.accountAddChoiceMessageClaude" : "settings.accountAddChoiceMessage", { agent }),
			confirmLabel: t("settings.accountAddChoiceSignIn"),
			cancelLabel: t("kanban.cancel"),
		};
		// Nothing is created until the user chooses; a re-login renews an account that already exists.
		const choice = accountId
			? true
			: claude
				? await confirm({ ...options, alternativeAction: { label: t("settings.accountLoginAddUnsigned"), value: "unsigned" } })
				: await confirm(options);
		if (!choice) return;
		setLoginBusy(true);
		let started: AccountLoginState | null = null;
		let created = false;
		try {
			const response = await api.request.startAccountLogin({ kind, remoteViewer: !isElectrobun, ...(accountId ? { accountId } : {}) });
			const { created: wasCreated, ...state } = response;
			created = wasCreated;
			started = state;
			const startedId = started.loginId;
			loginsRef.current = { ...loginsRef.current, [kind]: started };
			setLogins((prev) => ({ ...prev, [kind]: started }));
			let login = started;
			// Joining a sign-in that is already running needs no second step.
			if (login.phase === "ready") {
				login = choice === "unsigned"
					? await api.request.addClaudeAccountWithoutLogin({ loginId: startedId })
					: await api.request.beginAccountLogin({ loginId: startedId });
				// A cancel from the list that landed meanwhile must not bring the sign-in back.
				if (loginsRef.current[kind]?.loginId !== startedId) return;
			}
			setLogins((prev) => ({ ...prev, [kind]: login }));
			setShownLogin(kind);
		} catch (err) {
			// Close only a record this handler created and that failed for its own reason: a refusal
			// means another window moved the shared record on, and closing it would kill their sign-in.
			if (created && started?.phase === "ready" && !isAccountLoginRefusal(err)) void api.request.closeAccountLogin({ loginId: started.loginId }).catch(() => {});
			// The user cancelled meanwhile: nothing left to report.
			if (started && loginsRef.current[kind]?.loginId !== started.loginId) return;
			// Joined a sign-in another window is starting right now: it is running, not failed.
			if (started && isLoginAlreadyStarted(err)) {
				setShownLogin(kind);
				return;
			}
			toast.error(t("settings.accountLoginStartFailed", { error: err instanceof Error ? err.message : String(err) }), { source: "settings" });
		} finally {
			setLoginBusy(false);
		}
	}, [t]);

	const handleRetryLogin = useCallback(async (login: AccountLoginState) => {
		setLoginBusy(true);
		try {
			const next = await api.request.restartAccountLogin({ loginId: login.loginId, remoteViewer: !isElectrobun });
			setLogins((prev) => ({ ...prev, [login.kind]: next }));
		} catch (err) {
			toast.error(t("settings.accountLoginStartFailed", { error: err instanceof Error ? err.message : String(err) }), { source: "settings" });
		} finally {
			setLoginBusy(false);
		}
	}, [t]);

	const handleBeginLogin = useCallback(async (login: AccountLoginState) => {
		setLoginBusy(true);
		try {
			const next = await api.request.beginAccountLogin({ loginId: login.loginId });
			setLogins((prev) => (prev[login.kind]?.loginId === login.loginId ? { ...prev, [login.kind]: next } : prev));
		} catch (err) {
			// Another window began it first; its `accountLoginChanged` push brings the running state.
			if (isLoginAlreadyStarted(err)) return;
			toast.error(t("settings.accountLoginStartFailed", { error: err instanceof Error ? err.message : String(err) }), { source: "settings" });
		} finally {
			setLoginBusy(false);
		}
	}, [t]);

	const handleAddUnsigned = useCallback(async (login: AccountLoginState) => {
		setLoginBusy(true);
		try {
			const next = await api.request.addClaudeAccountWithoutLogin({ loginId: login.loginId });
			// The accounts list refreshes from the host's `accountLoginChanged` push.
			setLogins((prev) => ({ ...prev, [login.kind]: next }));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : String(err), { source: "settings" });
		} finally {
			setLoginBusy(false);
		}
	}, []);

	/** Cancel, Close and Done are one backend call: stop our process, keep only a verified account. */
	const handleCloseLogin = useCallback(async (login: AccountLoginState) => {
		setLoginBusy(true);
		try {
			await api.request.closeAccountLogin({ loginId: login.loginId });
		} catch {
			// already gone on the host — the local view closes either way
		} finally {
			setLogins((prev) => (prev[login.kind]?.loginId === login.loginId ? { ...prev, [login.kind]: null } : prev));
			setShownLogin(null);
			setLoginBusy(false);
		}
	}, []);

	const handleStartEditApi = useCallback(
		(account: AgentAccount) =>
			run(async () => {
				const draft = await api.request.getAgentApiProfileDraft({ kind: "claude", accountId: account.id });
				setApiForm({
					label: draft.label,
					baseUrl: draft.baseUrl,
					apiKey: draft.apiKey,
					model: draft.model,
					slots: slotsFromModels(draft.slotModels),
					envText: draft.envText,
				});
				setApiEdit({ id: account.id });
			}),
		[run],
	);

	const closeApiForm = useCallback(() => {
		setApiForm(null);
		setApiEdit(null);
	}, []);

	const handleSaveApiProfile = useCallback(async () => {
		if (!apiForm) return;
		setApiSaving(true);
		try {
			if (apiEdit) {
				await api.request.updateAgentApiProfile({
					kind: "claude",
					accountId: apiEdit.id,
					label: apiForm.label.trim() || undefined,
					// undefined clears baseUrl/model; the key field is prefilled, so it is
					// sent as-is (unchanged unless the user edited it; empty clears it).
					baseUrl: apiForm.baseUrl.trim() || undefined,
					apiKey: apiForm.apiKey,
					model: apiForm.model.trim() || undefined,
					slotModels: slotsToPayload(apiForm.slots),
					// Always sent so clearing the textarea clears the env (full replacement).
					envText: apiForm.envText,
				});
			} else {
				await api.request.addAgentApiProfile({
					kind: "claude",
					label: apiForm.label.trim() || undefined,
					baseUrl: apiForm.baseUrl.trim() || undefined,
					apiKey: apiForm.apiKey.trim() || undefined,
					model: apiForm.model.trim() || undefined,
					slotModels: slotsToPayload(apiForm.slots),
					envText: apiForm.envText.trim() || undefined,
				});
			}
			closeApiForm();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : String(err), { source: "settings" });
		} finally {
			setApiSaving(false);
			reload();
			notifyAgentAccountsChanged();
		}
	}, [apiForm, apiEdit, closeApiForm, reload]);

	const envEditorRef = useRef(envEditor);
	envEditorRef.current = envEditor;

	// A save that resolves after its editor was closed, or reopened, must not close the current one.
	const closeEnvEditor = useCallback((kind: AgentAccountKind, accountId: string, token: number) => {
		if (envEditorRef.current?.token !== token) return;
		setEnvEditor(null);
		document.getElementById(envButtonId(kind, accountId))?.focus();
	}, []);

	const handleEnvSaved = useCallback(
		(kind: AgentAccountKind, accountId: string, token: number) => {
			closeEnvEditor(kind, accountId, token);
			reload();
			notifyAgentAccountsChanged();
			toast.success(t("settings.accountsEnvSaved"), { source: "settings" });
		},
		[closeEnvEditor, reload, t],
	);

	const handleSetActive = useCallback(
		(kind: AgentAccountKind, accountId: string | null) => {
			// Setting the DEFAULT account only changes the preselect for future
			// launches — it no longer swaps ~/.codex/auth.json or moves any running
			// session's cost, so no confirmation is needed (per-launch is the guard).
			run(() => api.request.setActiveAgentAccount({ kind, accountId }));
		},
		[run],
	);

	const handleRemove = useCallback(
		async (kind: AgentAccountKind, account: AgentAccount) => {
			const ok = await confirm({
				title: t("settings.accountsRemoveConfirmTitle"),
				message: t("settings.accountsRemoveConfirmMessage", { label: account.label }),
				confirmLabel: t("settings.accountsRemoveConfirmLabel"),
				danger: true,
			});
			if (!ok) return;
			run(() => api.request.removeAgentAccount({ kind, accountId: account.id }));
		},
		[run, t],
	);

	const handleAutoExcluded = useCallback(
		(kind: RoutableAccountKind, accountId: string | null, excluded: boolean) =>
			run(() => api.request.setAutoAccountExcluded({ kind, accountId, excluded })),
		[run],
	);

	const handleRename = useCallback(
		(kind: AgentAccountKind, accountId: string, label: string) =>
			run(() => api.request.renameAgentAccount({ kind, accountId, label })),
		[run],
	);

	// A running sign-in is reopened only for the same target; another target goes to the host, which refuses it.
	function openOrStartLogin(kind: AgentAccountKind, accountId?: string) {
		if (logins[kind] && logins[kind]!.reloginOf === accountId) setShownLogin(kind);
		else void handleStartAdd(kind, accountId);
	}

	function reloginLabelOf(kind: AgentAccountKind, accounts: AgentAccount[]): string | null {
		const target = logins[kind]?.reloginOf;
		return target ? (accounts.find((a) => a.id === target)?.label ?? null) : null;
	}

	// The host holds one agy sign-in at a time: a button for another target would only end in its refusal.
	function agySignInBlocked(kind: AgentAccountKind, accountId?: string): boolean {
		const login = logins[kind];
		return kind === "agy" && !!login && ACTIVE_LOGIN_PHASES.has(login.phase) && login.reloginOf !== accountId;
	}

	function renderAgentBlock(
		kind: AgentAccountKind,
		title: string,
		accounts: AgentAccount[],
		activeId: string | null,
		extraRows: ReactNode,
		emptyHint: ReactNode,
	) {
		// Managed agy accounts need symlinks and a HOME override; a Windows host refuses them.
		const agyUnsupported = kind === "agy" && state !== null && !state.agy.supported;
		return (
			<div className="bg-glass-card border border-edge rounded-xl p-4 space-y-2.5">
				<div className="flex items-center gap-2">
					<span className="text-fg text-sm font-semibold flex-1">{title}</span>
					{/* omp, pi and agy have no single "current login" to import: an account is a fresh agent dir or home. */}
					{!isAgentDirAccountKind(kind) && kind !== "agy" ? (
						<button
							type="button"
							onClick={() => handleImport(kind)}
							disabled={busy}
							className="px-2.5 py-1 text-accent text-xs font-medium hover:bg-accent/10 rounded-lg transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] disabled:opacity-50"
						>
							{t("settings.accountsImportCurrent")}
						</button>
					) : null}
					{agyUnsupported ? null : (
						<button
							type="button"
							onClick={() => openOrStartLogin(kind)}
							disabled={busy || loginBusy || apiForm !== null || agySignInBlocked(kind)}
							className="px-2.5 py-1 text-accent text-xs font-medium hover:bg-accent/10 rounded-lg transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] disabled:opacity-50"
						>
							{t("settings.accountsAdd")}
						</button>
					)}
					{kind === "claude" ? (
						<button
							type="button"
							onClick={() => setApiForm(EMPTY_API_FORM)}
							disabled={busy || apiForm !== null}
							className="px-2.5 py-1 text-accent text-xs font-medium hover:bg-accent/10 rounded-lg transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] disabled:opacity-50"
						>
							{t("settings.accountsAddApiButton")}
						</button>
					) : null}
				</div>
				<div className="space-y-1.5">
					<div role="radiogroup" aria-label={title} className="space-y-1.5">
					{extraRows}
					{accounts.map((account) => (
						<Fragment key={account.id}>
						<AccountRow
							kind={kind}
							label={account.label}
							identity={account.identity}
							api={account.api}
							note={(kind === "claude" || kind === "agy") && account.auth !== "api" && !account.identity ? t("settings.accountsNotSignedIn") : null}
							onSignIn={kind === "agy" && !agyUnsupported ? () => openOrStartLogin(kind, account.id) : undefined}
							signInDisabled={busy || loginBusy || apiForm !== null || agySignInBlocked(kind, account.id)}
							isActive={account.id === activeId}
							onActivate={account.id === activeId ? undefined : () => handleSetActive(kind, account.id)}
							onRename={account.auth === "api" ? undefined : (label) => handleRename(kind, account.id, label)}
							onEditApi={account.auth === "api" ? () => handleStartEditApi(account) : undefined}
							onRemove={() => handleRemove(kind, account)}
							env={
								account.auth === "api"
									? undefined
									: {
											open: envEditor?.kind === kind && envEditor.accountId === account.id,
											buttonId: envButtonId(kind, account.id),
											editorId: envEditorId(kind, account.id),
											onToggle: () =>
												envEditor?.kind === kind && envEditor.accountId === account.id
													? closeEnvEditor(kind, account.id, envEditor.token)
													: setEnvEditor({ kind, accountId: account.id, token: ++envEditorTokens.current }),
										}
							}
							envKeys={account.envKeys}
							// An agy account that is not signed in is never routed, so it has nothing to switch.
							autoSwitch={account.auth === "api" || (kind === "agy" && !account.identity) ? undefined : autoSwitchFor(kind, account.id)}
							showWorkspaceId={kind === "codex" && workspaceIdNeeded(account.identity)}
							t={t}
						/>
						{envEditor?.kind === kind && envEditor.accountId === account.id ? (
							<AccountEnvEditor
								key={envEditor.token}
								id={envEditorId(kind, account.id)}
								kind={kind}
								accountId={account.id}
								label={account.label}
								onClose={() => closeEnvEditor(kind, account.id, envEditor.token)}
								onSaved={() => handleEnvSaved(kind, account.id, envEditor.token)}
								t={t}
							/>
						) : null}
						</Fragment>
					))}
					</div>
					{accounts.length === 0 && !extraRows && !emptyHint ? (
						<p className="text-fg-muted text-xs">{t("settings.accountsNoneYet")}</p>
					) : null}
					{emptyHint}
				</div>
				{logins[kind] && shownLogin !== kind ? (
					<LoginInProgressRow
						login={logins[kind]!}
						reloginLabel={reloginLabelOf(kind, accounts)}
						onOpen={() => setShownLogin(kind)}
						onCancel={() => void handleCloseLogin(logins[kind]!)}
						t={t}
					/>
				) : null}
				{kind === "claude" && apiForm ? (
					<ApiProfileFormCard
						draft={apiForm}
						saving={apiSaving}
						editing={apiEdit !== null}
						onChange={setApiForm}
						onSave={handleSaveApiProfile}
						onCancel={closeApiForm}
						t={t}
					/>
				) : null}
			</div>
		);
	}

	if (!state) {
		return (
			<SettingsEntry anchor="agent-accounts">
				<SettingsSection
					title={t("settings.agentAccounts")}
					description={t(ownHarness ? "settings.agentAccountsDescWithHarness" : "settings.agentAccountsDesc")}
					helpTopicId="settings.accounts"
				>
					<p className="text-fg-muted text-xs">…</p>
				</SettingsSection>
			</SettingsEntry>
		);
	}

	// Logins projects pin via CLAUDE_CONFIG_DIR: not switchable here (the project's
	// config picks them), so they render as informational rows under the radios.
	const pinnedRows = pinnedLogins.length > 0 ? (
		<div className="space-y-1.5" data-testid="pinned-claude-logins">
			{pinnedLogins.map((login) => (
				<div
					key={login.configDir}
					className="flex flex-wrap items-center gap-2.5 px-3 py-2 bg-elevated/50 border border-edge border-dashed rounded-lg"
				>
					<span aria-hidden className="w-3.5 h-3.5 shrink-0" />
					<div className="basis-40 min-w-0 flex-1 flex flex-wrap items-center gap-2">
						<span className="text-fg-2 text-sm whitespace-nowrap streamer-private" title={login.configDir}>
							{t("settings.accountsProjectLogin", { dir: shortClaudeConfigDir(login.configDir) })}
						</span>
						<IdentityBadges identity={login.identity} kind="claude" t={t} />
					</div>
					<span className="ml-auto text-fg-muted text-xs streamer-private">
						{t("settings.accountsPinnedBy", { projects: login.projectNames.join(", ") })}
					</span>
				</div>
			))}
			{/* Only a per-task account pick overrides a pin; the default account does not. */}
			{state.claude.accounts.length > 0 ? (
				<p className="text-fg-muted text-xs">{t("settings.accountsPinnedKept")}</p>
			) : (
				<p className="text-fg-muted text-xs">{t("settings.accountsPinnedHint")}</p>
			)}
		</div>
	) : null;

	// ~/.codex gets a row whenever Auto could route to it on its own: as the default, or as a
	// distinct login beside a managed default. A twin of a managed account is that account.
	const codexTwin = managedCodexTwin(state);
	const codexUnmanaged =
		state.codex.currentIdentity && (state.codex.activeId === null || !codexTwin) ? state.codex.currentIdentity : null;

	const workspaceIdNeeded = codexWorkspaceIdNeeded(state);

	// "Auto (balanced)" sits beside the accounts as one more default: it earns its
	// row once two subscription logins could be balanced, and keeps it while chosen.
	function autoSwitchFor(kind: AgentAccountKind, accountId: string | null) {
		if (!isRoutableAccountKind(kind)) return undefined;
		if (!state || !autoRowEarned(state, kind)) return undefined;
		const excluded = state[kind].autoExcluded?.includes(exclusionKey(kind, accountId)) === true;
		return { included: !excluded, onToggle: () => handleAutoExcluded(kind, accountId, !excluded) };
	}
	const codexSystemSwitch = codexTwin ? undefined : autoSwitchFor("codex", null);
	const autoRow = (kind: RoutableAccountKind) => {
		const kindState = state[kind];
		if (!autoRowEarned(state, kind)) return null;
		return (
			<AccountRow
				kind={kind}
				label={t("launch.accountAuto")}
				labelPublic
				identity={null}
				note={t("launch.accountAutoHint")}
				isActive={kindState.autoDefault === true}
				onActivate={kindState.autoDefault ? undefined : () => handleSetActive(kind, AUTO_ACCOUNT_ID)}
				t={t}
			/>
		);
	};
	const claudeActiveId = state.claude.autoDefault ? AUTO_ACCOUNT_ID : state.claude.activeId;
	const codexActiveId = state.codex.autoDefault ? AUTO_ACCOUNT_ID : state.codex.activeId;
	const agyActiveId = state.agy.autoDefault ? AUTO_ACCOUNT_ID : state.agy.activeId;

	return (
		<SettingsEntry anchor="agent-accounts">
			<SettingsSection
				title={t("settings.agentAccounts")}
				description={t(ownHarness ? "settings.agentAccountsDescWithHarness" : "settings.agentAccountsDesc")}
				helpTopicId="settings.accounts"
			>
			{/* Own harness off = hidden, like harness tasks: its accounts stay on disk. */}
			{ownHarness ? <HarnessAccountsBlock t={t} /> : null}
			<BedrockAccountsBlock agents={agents} onAgentsChange={onAgentsChange} t={t} />
			{renderAgentBlock(
				"claude",
				"Claude Code",
				state.claude.accounts,
				claudeActiveId,
				<>
					{autoRow("claude")}
					<AccountRow
						kind="claude"
						label={t("settings.accountsDefaultLogin", { dir: state.claude.systemConfigDir })}
						identity={state.claude.systemIdentity}
						note={state.claude.systemIdentity ? null : t("settings.accountsNotSignedIn")}
						autoSwitch={state.claude.systemIdentity ? autoSwitchFor("claude", null) : undefined}
						isActive={claudeActiveId === null}
						onActivate={
							claudeActiveId === null
								? undefined
								: () => handleSetActive("claude", null)
						}
						t={t}
					/>
				</>,
				pinnedRows,
			)}
			{renderAgentBlock(
				"codex",
				"Codex",
				state.codex.accounts,
				codexActiveId,
				autoRow("codex"),
				codexUnmanaged ? (
					<div className="flex flex-wrap items-center gap-2.5 px-3 py-2 bg-elevated/50 border border-edge border-dashed rounded-lg">
						<span aria-hidden className="w-3.5 h-3.5 rounded-full border-2 border-warning/60 shrink-0" />
						<div className="basis-40 min-w-0 flex-1 flex flex-wrap items-center gap-2">
							<span className="text-fg-2 text-sm whitespace-nowrap">{t("settings.accountsUnmanaged")}</span>
							<IdentityBadges identity={codexUnmanaged} kind="codex" showWorkspaceId={workspaceIdNeeded(codexUnmanaged)} t={t} />
						</div>
						<span className="ml-auto text-fg-muted text-xs">{t("settings.accountsUnmanagedHint")}</span>
						{codexSystemSwitch ? <AutoExclusionSwitch {...codexSystemSwitch} label={t("settings.accountsUnmanaged")} t={t} /> : null}
					</div>
				) : null,
			)}
			{renderAgentBlock(
				"omp",
				"Oh My Pi (omp)",
				state.omp.accounts,
				state.omp.activeId,
				<AccountRow
					kind="omp"
					label={t("settings.accountsOmpDefaultLogin")}
					identity={null}
					isActive={state.omp.activeId === null}
					onActivate={state.omp.activeId === null ? undefined : () => handleSetActive("omp", null)}
					t={t}
				/>,
				null,
			)}
			{renderAgentBlock(
				"pi",
				"Pi",
				state.pi.accounts,
				state.pi.activeId,
				<AccountRow
					kind="pi"
					label={t("settings.accountsPiDefaultLogin")}
					identity={null}
					isActive={state.pi.activeId === null}
					onActivate={state.pi.activeId === null ? undefined : () => handleSetActive("pi", null)}
					t={t}
				/>,
				null,
			)}
			{renderAgentBlock(
				"agy",
				"Antigravity (agy)",
				state.agy.accounts,
				agyActiveId,
				<>
					{autoRow("agy")}
					<AccountRow
						kind="agy"
						label={t("settings.accountsAgyDefaultLogin")}
						identity={null}
						isActive={agyActiveId === null}
						onActivate={agyActiveId === null ? undefined : () => handleSetActive("agy", null)}
						t={t}
					/>
				</>,
				null,
			)}
			<p className="text-fg-muted text-xs">{t("settings.accountsNewSessionsHint")}</p>
			{shownLogin && logins[shownLogin] ? (
				<AccountLoginModal
					login={logins[shownLogin]!}
					busy={loginBusy}
					onHide={() => setShownLogin(null)}
					onCancel={() => void handleCloseLogin(logins[shownLogin]!)}
					onRetry={() => void handleRetryLogin(logins[shownLogin]!)}
					onBegin={() => void handleBeginLogin(logins[shownLogin]!)}
					onAddUnsigned={() => void handleAddUnsigned(logins[shownLogin]!)}
					onDone={() => void handleCloseLogin(logins[shownLogin]!)}
					t={t}
				/>
			) : null}
			</SettingsSection>
		</SettingsEntry>
	);
}
