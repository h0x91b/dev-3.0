import { useEffect, useId, useState } from "react";
import {
	contextLimits,
	DEFAULT_CONTEXT_LIMITS,
	type HarnessContextLimits,
	type HarnessContextLimitsSetting,
	type HarnessContextLimitsState,
	limitsForModel,
	limitsOnWindow,
	familyMinWindow,
	modelFamily,
	type ModelFamilyLimits,
} from "../../../shared/harness-context-limits";
import type { HarnessModelOption } from "../../../shared/harness-conversation";
import { cachedHarnessModels, loadHarnessModels } from "../../harness/model-lists";
import type { TFunction } from "../../i18n";
import { formatTokens } from "../../harness/composer-commands";
import { api } from "../../rpc";
import { toast } from "../../toast";
import Select from "../Select";

const pct = (fraction: number) => Math.round(fraction * 100);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** The `provider/id` shape the host keeps a model override under (`parseContextLimitsSetting`). */
const MODEL_KEY = /^[^/\s]+\/\S+$/;

/** Whether the account has anything of its own: values, or a model override. */
export function hasCustomLimits(setting: HarnessContextLimitsSetting): boolean {
	return setting.soft !== undefined || setting.hard !== undefined || Object.keys(setting.models ?? {}).length > 0;
}

type Field = "soft" | "hard";

/** Where pi really warns and compacts on a window too small for the stated limits; null when they stand as set. */
export function effectiveOnWindow(limits: HarnessContextLimits, contextWindow: number | undefined): HarnessContextLimits | null {
	if (!contextWindow) return null;
	const acting = limitsOnWindow(limits, contextWindow);
	return acting.hard < limits.hard ? acting : null;
}

/**
 * What a typed percent becomes once clamped, and the note that says so; null when it stood as typed. The other value
 * keeps its exact figure (a GPT Astra row's 300k stays 300k) unless the 5-point gap moves it (review 2697 W1).
 */
export function applyLimit(current: HarnessContextLimits, field: Field, percent: number, t: TFunction): { limits: HarnessContextLimits; note: string | null } {
	const typed = percent / 100;
	const whole = Math.round(percent) / 100;
	const raw = contextLimits(field === "soft" ? { soft: whole, hard: current.hard } : { soft: current.soft, hard: whole }, DEFAULT_CONTEXT_LIMITS, true);
	const round = (value: number) => Math.round(value * 100) / 100;
	const limits = field === "soft" ? { soft: raw.soft, hard: raw.hard === current.hard ? current.hard : round(raw.hard) } : { soft: raw.soft, hard: round(raw.hard) };
	if (field === "soft") {
		const clamped = limits.soft !== typed ? t(limits.soft > typed ? "harnessAccounts.clampedLow" : "harnessAccounts.clampedHigh", { value: String(pct(limits.soft)) }) : null;
		const moved = limits.hard !== current.hard ? t("harnessAccounts.compactMoved", { value: String(pct(limits.hard)) }) : null;
		return { limits, note: [clamped, moved].filter(Boolean).join(" ") || null };
	}
	if (limits.hard !== typed) return { limits, note: t(limits.hard > typed ? "harnessAccounts.clampedLow" : "harnessAccounts.clampedHigh", { value: String(pct(limits.hard)) }) };
	return { limits, note: null };
}

/**
 * A model row's limits in tokens of its own window, as they act: where pi really compacts (earlier on a small window)
 * and the warning kept below it. Where the account's pi settings set `reserveTokens`, that sets the compaction point,
 * and a warning at or past it can never show (review 2697 N3).
 */
export function modelTokensLine(limits: HarnessContextLimits, contextWindow: number, piReserve: number | null, t: TFunction): string {
	const at = (fraction: number) => ({ percent: String(pct(fraction)), tokens: formatTokens(Math.round(contextWindow * fraction)) });
	// Two decimals for a million-token window: "1.1M" would make 21% = 220k read wrong on 1.05M.
	const window = contextWindow >= 1_000_000 ? `${Number((contextWindow / 1_000_000).toFixed(2))}M` : formatTokens(contextWindow);
	if (piReserve !== null) {
		const piAt = Math.max(0, 1 - piReserve / contextWindow);
		const values = { soft: at(limits.soft).percent, softTokens: at(limits.soft).tokens, hard: at(piAt).percent, hardTokens: at(piAt).tokens, window };
		return t(limits.soft >= piAt ? "harnessAccounts.tokensPiBeforeWarn" : "harnessAccounts.tokensPiCompacts", values);
	}
	const earlier = effectiveOnWindow(limits, contextWindow);
	const acting = earlier ?? limits;
	const values = { soft: at(acting.soft).percent, softTokens: at(acting.soft).tokens, hard: at(acting.hard).percent, hardTokens: at(acting.hard).tokens, window };
	return t(earlier ? "harnessAccounts.effectiveModel" : "harnessAccounts.tokensModel", values);
}

/** Two percent inputs that save on blur or Enter and put the stored value back on Escape. */
function LimitInputs({
	limits,
	onSave,
	compactLocked,
	describedBy,
	compact = false,
	label,
	t,
}: {
	limits: HarnessContextLimits;
	onSave: (field: Field, percent: number) => void;
	compactLocked: boolean;
	describedBy?: string;
	compact?: boolean;
	label?: string;
	t: TFunction;
}) {
	const ids = { soft: useId(), hard: useId() };
	const [draft, setDraft] = useState({ soft: String(pct(limits.soft)), hard: String(pct(limits.hard)) });
	useEffect(() => setDraft({ soft: String(pct(limits.soft)), hard: String(pct(limits.hard)) }), [limits.soft, limits.hard]);
	const commit = (field: Field) => {
		const value = Number(draft[field]);
		if (draft[field].trim() === "" || !Number.isFinite(value)) setDraft((d) => ({ ...d, [field]: String(pct(limits[field])) }));
		else if (value !== pct(limits[field])) onSave(field, value);
	};
	const input = (field: Field, text: string) => (
		<div className="flex flex-col gap-1">
			<label htmlFor={ids[field]} className={`text-xs text-fg-2 ${compact ? "sr-only" : ""}`}>
				{label ? `${label}: ${text}` : text}
			</label>
			<div className="flex items-center gap-1">
				<input
					id={ids[field]}
					type="number"
					inputMode="numeric"
					min={field === "soft" ? 10 : 15}
					max={field === "soft" ? 90 : 95}
					value={draft[field]}
					disabled={field === "hard" && compactLocked}
					aria-describedby={describedBy}
					onChange={(event) => setDraft((d) => ({ ...d, [field]: event.target.value }))}
					onBlur={() => commit(field)}
					onKeyDown={(event) => {
						if (event.key === "Enter") commit(field);
						if (event.key === "Escape") {
							event.stopPropagation();
							setDraft((d) => ({ ...d, [field]: String(pct(limits[field])) }));
						}
					}}
					data-testid={`context-limit-${field}`}
					className="w-20 rounded-md border border-edge bg-raised px-2 py-1.5 text-sm tabular-nums text-fg focus:border-accent disabled:opacity-60 max-sm:py-3"
				/>
				<span className="text-xs text-fg-3" aria-hidden>
					{compact ? "%" : t("harnessAccounts.percentOfWindow")}
				</span>
			</div>
		</div>
	);
	return (
		<div className="flex flex-wrap items-end gap-4">
			{input("soft", t("harnessAccounts.warnAt"))}
			{input("hard", t("harnessAccounts.compactAt"))}
		</div>
	);
}

/**
 * Settings → dev3 harness accounts → Context limits (H10c): when the agent is warned and when pi compacts, per account
 * and per model. The account's own pi `reserveTokens` wins over Compact at, so the panel says so and locks that field.
 */
export default function HarnessContextLimitsPanel({ accountId, signedIn, id, onChange, t }: { accountId: string; signedIn: boolean; id: string; onChange: (custom: boolean) => void; t: TFunction }) {
	const [state, setState] = useState<HarnessContextLimitsState | null>(null);
	const [models, setModels] = useState<HarnessModelOption[] | null>(null);
	const [modelsFailed, setModelsFailed] = useState(false);
	const [notes, setNotes] = useState<Record<string, string | null>>({});
	const noteId = useId();
	const hintId = useId();
	const addNoteId = useId();

	const listModels = () => {
		setModelsFailed(false);
		api.request.listHarnessModels({ accountId }).then(setModels, () => setModelsFailed(true));
	};
	useEffect(() => {
		api.request.getHarnessContextLimits({ accountId }).then(setState, (err) => toast.error(t("harnessAccounts.limitsLoadFailed", { error: errorText(err) }), { source: "settings" }));
		if (signedIn) listModels();
	}, [accountId, signedIn]);

	if (!state) return <p id={id} className="px-3 text-xs text-fg-muted">…</p>;
	const { setting, piReserve } = state;

	const save = (next: HarnessContextLimitsSetting) => {
		api.request.setHarnessContextLimits({ accountId, setting: next }).then(
			(saved) => {
				setState(saved);
				onChange(hasCustomLimits(saved.setting));
				// The composer's list carries the models' token points, which its meter measures against.
				if (cachedHarnessModels(accountId)) loadHarnessModels(accountId).catch(() => {});
			},
			(err) => toast.error(t("harnessAccounts.limitsSaveFailed", { error: errorText(err) }), { source: "settings" }),
		);
	};
	const account = limitsForModel(setting, null);
	const windowOf = (key: string) => models?.find((model) => `${model.provider}/${model.id}` === key)?.contextWindow;
	/** GPT-6.3 Astra on a ChatGPT sign-in has token limits of its own. */
	const onAstra = (key: string) => models?.find((model) => `${model.provider}/${model.id}` === key)?.chatgptAstra === true;
	const familyOf = (key: string) => modelFamily(key, windowOf(key), onAstra(key), setting);
	const limitsOf = (key: string) => limitsForModel(setting, key, { contextWindow: windowOf(key), chatgptAstra: onAstra(key) });
	const saveAccount = (field: Field, percent: number) => {
		const { limits, note } = applyLimit(account, field, percent, t);
		setNotes((n) => ({ ...n, account: note }));
		save({ ...setting, soft: limits.soft, hard: limits.hard });
	};
	const saveModel = (key: string, field: Field, percent: number) => {
		const { limits, note } = applyLimit(limitsOf(key), field, percent, t);
		setNotes((n) => ({ ...n, [key]: note }));
		save({ ...setting, models: { ...setting.models, [key]: { soft: limits.soft, hard: limits.hard } } });
	};
	const addModel = (typed: string) => {
		const key = typed.trim();
		if (!MODEL_KEY.test(key)) return setNotes((n) => ({ ...n, add: t("harnessAccounts.modelKeyInvalid") }));
		setNotes((n) => ({ ...n, add: null }));
		const seed = limitsOf(key);
		if (!overridden.includes(key)) save({ ...setting, models: { ...setting.models, [key]: { soft: seed.soft, hard: seed.hard } } });
	};
	const removeModel = (key: string) => {
		const { [key]: _removed, ...rest } = setting.models ?? {};
		save({ ...setting, models: rest });
	};
	const overridden = Object.keys(setting.models ?? {});
	const piOnlyModels = Object.keys(piReserve.models).filter((key) => !overridden.includes(key));
	// A listed model on a family's token limits gets its row without an override: it does not run on the account's values.
	const familyRows = (models ?? []).map((model) => `${model.provider}/${model.id}`).filter((key) => !overridden.includes(key) && familyOf(key) !== null && !familyOf(key)?.accountFirst);
	// A family that gives way to the account's values is one line, not a row for each of its many models.
	const accountFamily = (models ?? []).map((model) => familyOf(`${model.provider}/${model.id}`)).find((family) => family?.accountFirst);
	const addable = (models ?? []).map((model) => `${model.provider}/${model.id}`).filter((key) => !overridden.includes(key) && !familyRows.includes(key));
	const custom = setting.soft !== undefined || setting.hard !== undefined;
	// pi reads a model's own reserveTokens before the global one.
	const piReserveFor = (key: string): number | null => piReserve.models[key] ?? piReserve.global;
	const piSetsReserve = (key: string) => piReserveFor(key) !== null;
	const earlier = (models ?? [])
		.map((model) => `${model.provider}/${model.id}`)
		.filter((key) => !overridden.includes(key) && !familyRows.includes(key) && !piSetsReserve(key))
		.flatMap((key) => {
			const acting = effectiveOnWindow(account, windowOf(key));
			return acting ? [`${key} (${pct(acting.hard)}%)`] : [];
		});

	const familyText = (family: ModelFamilyLimits) =>
		t(family.targetTokens ? "harnessAccounts.familyDefaultTarget" : "harnessAccounts.familyDefault", {
			family: family.family,
			window: formatTokens(familyMinWindow(family)),
			soft: formatTokens(family.softTokens),
			hard: formatTokens(family.hardTokens),
			target: formatTokens(family.targetTokens ?? 0),
		});

	return (
		<div id={id} className="flex flex-col gap-3 rounded-lg bg-base px-3 py-3 text-sm" data-testid={`context-limits-${accountId}`}>
			<p className="text-xs text-fg-3 text-pretty">{t("harnessAccounts.limitsIntro")}</p>
			<LimitInputs limits={account} onSave={saveAccount} compactLocked={piReserve.global !== null} describedBy={`${hintId} ${noteId}`} t={t} />
			<p id={hintId} className="text-xs text-fg-muted">
				{t("harnessAccounts.limitsHint")} {t("harnessAccounts.limitsTokensWin")}
			</p>
			<p id={noteId} aria-live="polite" className="text-xs text-fg-2 empty:hidden" data-testid="context-limits-note">
				{notes.account ?? ""}
			</p>
			{piReserve.global !== null && (
				<p className="text-xs text-fg-3" data-testid="context-limits-pi-global">
					{t("harnessAccounts.piReserveGlobal", { tokens: piReserve.global.toLocaleString() })}
				</p>
			)}
			{accountFamily && (
				<p className="text-xs text-fg-2" data-testid="context-limits-account-family">
					{familyText(accountFamily)}
				</p>
			)}
			{earlier.length > 0 && (
				<p className="text-xs text-fg-3" data-testid="context-limits-effective">
					{t("harnessAccounts.effectiveAccount", { models: earlier.join(", ") })}
				</p>
			)}
			{piReserve.global === null && piOnlyModels.length > 0 && (
				<p className="text-xs text-fg-3" data-testid="context-limits-pi-models">
					{t("harnessAccounts.piReserveModels", { models: piOnlyModels.join(", ") })}
				</p>
			)}
			{custom && (
				<button type="button" onClick={() => save({ models: setting.models })} className="w-fit rounded px-1.5 py-0.5 text-xs text-accent hover:bg-elevated-hover hover:text-accent-emphasis">
					{t("harnessAccounts.resetLimits")}
				</button>
			)}

			<div className="flex flex-col gap-2">
				<h4 className="text-xs font-medium text-fg-2">{t("harnessAccounts.modelOverrides")}</h4>
				{[...overridden, ...familyRows].map((key) => {
					const piModel = piReserve.models[key];
					const rowNote = `${noteId}-${key}`;
					const listed = !models || models.some((model) => `${model.provider}/${model.id}` === key);
					const window = windowOf(key);
					const limits = limitsOf(key);
					const tokensLine = window ? modelTokensLine(limits, window, piReserveFor(key), t) : null;
					const family = familyRows.includes(key) ? familyOf(key) : null;
					const describedBy = [rowNote, family && `${rowNote}-family`, tokensLine && `${rowNote}-tokens`].filter(Boolean).join(" ");
					return (
						<div key={key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid={`context-limits-model-${key}`}>
							<span className="min-w-0 basis-full font-mono text-xs text-fg-2 sm:basis-64 sm:truncate">
								{key}
								{!listed && <span className="ml-2 font-sans text-fg-muted">{t("harnessAccounts.notListed")}</span>}
							</span>
							<LimitInputs limits={limits} onSave={(field, percent) => saveModel(key, field, percent)} compactLocked={piReserve.global !== null || piModel !== undefined} describedBy={describedBy} compact label={key} t={t} />
							{!family && (
								<button
									type="button"
									onClick={() => removeModel(key)}
									aria-label={t("harnessAccounts.removeOverrideFor", { model: key })}
									className="rounded px-1.5 py-0.5 text-xs text-fg-3 hover:bg-elevated-hover hover:text-fg"
								>
									{t("harnessAccounts.removeOverride")}
								</button>
							)}
							{family && (
								<p id={`${rowNote}-family`} className="basis-full text-xs text-fg-2" data-testid={`context-limits-family-${key}`}>
									{familyText(family)}
								</p>
							)}
							<p id={rowNote} aria-live="polite" className="basis-full text-xs text-fg-2 empty:hidden">
								{piModel !== undefined && piReserve.global === null ? t("harnessAccounts.piReserveModel", { tokens: piModel.toLocaleString() }) : (notes[key] ?? "")}
							</p>
							{tokensLine && (
								<p id={`${rowNote}-tokens`} className="basis-full text-xs tabular-nums text-fg-3" data-testid={`context-limits-tokens-${key}`}>
									{tokensLine}
								</p>
							)}
						</div>
					);
				})}
				<p id={addNoteId} aria-live="polite" className="text-xs text-fg-2 empty:hidden" data-testid="context-limits-add-note">
					{notes.add ?? ""}
				</p>
				{!signedIn ? (
					<p className="text-xs text-fg-muted">{t("harnessAccounts.signInForModels")}</p>
				) : modelsFailed ? (
					<p className="flex items-center gap-2 text-xs text-fg-muted">
						{t("harnessAccounts.modelsFailed")}
						<button type="button" onClick={listModels} className="rounded px-1.5 py-0.5 text-accent hover:bg-elevated-hover hover:text-accent-emphasis">
							{t("harnessAccounts.retry")}
						</button>
					</p>
				) : (
					<Select
						value=""
						options={addable.map((key) => ({ value: key, label: key }))}
						onChange={addModel}
						searchable
						allowCustom
						placeholder={t("harnessAccounts.addModelOverride")}
						ariaLabel={t("harnessAccounts.addModelOverride")}
						searchPlaceholder={t("harnessAccounts.findModel")}
						customOptionLabel={(query) => t("harnessAccounts.addCustomModel", { model: query.trim() })}
						emptyLabel={t("harnessAccounts.noModelMatch")}
						ariaDescribedBy={addNoteId}
						triggerClassName="w-fit max-w-full text-xs max-sm:py-3"
					/>
				)}
			</div>
		</div>
	);
}
