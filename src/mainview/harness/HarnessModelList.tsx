import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { HarnessModelOption, HarnessModelRef } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { overlayKit } from "../ui-kit/usePopover";
import { HarnessIcon } from "./HarnessIcon";

const modelValue = (model: HarnessModelRef) => `${model.provider}/${model.id}`;

function parseModel(value: string): HarnessModelRef | null {
	const slash = value.indexOf("/");
	return slash > 0 ? { provider: value.slice(0, slash), id: value.slice(slash + 1) } : null;
}

interface Row {
	value: string;
	model: HarnessModelRef | null;
	label: string;
	name?: string;
	section?: string;
}

interface HarnessModelListProps {
	/** The task's model; null is the account's default. */
	model: HarnessModelRef | null;
	/** The account's models as last listed; null until a list arrives. */
	models: HarnessModelOption[] | null;
	failed: boolean;
	onChange: (model: HarnessModelRef | null) => void;
	/** Enter with nothing typed: keep the model and leave the list. */
	onCancel: () => void;
}

/** The settings chip's model view: a filter over the account's models, which also takes a typed provider/id. */
function HarnessModelList({ model, models, failed, onChange, onCancel }: HarnessModelListProps) {
	const t = useT();
	const [query, setQuery] = useState("");
	const searchRef = useRef<HTMLInputElement>(null);
	const listId = useId();
	const current = model ? modelValue(model) : "";
	useEffect(() => searchRef.current?.focus(), []);
	// The list arrives after the panel opened: the kit sized the panel to what it held then.
	useEffect(() => overlayKit().scheduleReposition(), [models, failed, query]);

	// An account whose models are known but hold no default has nothing to go back to.
	const hasDefault = !models?.length || models.some((option) => option.isDefault);
	const listed: Row[] = [
		...(hasDefault ? [{ value: "", model: null, label: t("harness.modelDefault") }] : []),
		...(models ?? []).map((option) => ({ value: modelValue(option), model: { provider: option.provider, id: option.id }, label: modelValue(option), name: option.name, section: option.provider })),
	];
	const trimmed = query.trim().toLowerCase();
	const filtered = trimmed ? listed.filter((row) => `${row.label} ${row.name ?? ""}`.toLowerCase().includes(trimmed)) : listed;
	const typed = parseModel(query.trim());
	const typedIsNew = typed !== null && !listed.some((row) => row.value === query.trim());
	const offList = model !== null && !listed.some((row) => row.value === current);
	const rows: Row[] = [
		...(offList && !trimmed ? [{ value: current, model, label: current }] : []),
		...filtered,
		...(typedIsNew ? [{ value: query.trim(), model: typed, label: query.trim() }] : []),
	];

	const choose = (row: Row) => {
		if (row.value !== current) onChange(row.model);
		else onCancel();
	};

	// Enter commits what was typed: the exact row, then the typed provider/id, then the first match.
	// An empty filter keeps the model, so opening the menu and pressing Enter changes nothing.
	const enterRow = (): Row | undefined => {
		const typedText = query.trim();
		if (!typedText) return undefined;
		const lower = typedText.toLowerCase();
		const exact = rows.find((row) => row.value === typedText || row.label.toLowerCase() === lower || row.name?.toLowerCase() === lower);
		return exact ?? (typedIsNew ? rows[rows.length - 1] : filtered[0]);
	};

	const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
		event.preventDefault();
		const row = enterRow();
		if (row) choose(row);
		else onCancel();
	};

	// One section per provider, in the order each first appears: the launch default leads, and a provider
	// that `dev3ModelOrder` interleaves with another still gets a single header (review 2678 D1).
	const groups: { section?: string; rows: Row[] }[] = [];
	for (const row of rows) {
		const same = row.section !== undefined ? groups.find((group) => group.section === row.section) : undefined;
		const last = groups[groups.length - 1];
		if (same) same.rows.push(row);
		else if (row.section === undefined && last && last.section === undefined) last.rows.push(row);
		else groups.push({ section: row.section, rows: [row] });
	}
	const option = (row: Row) => (
		<button key={row.value || "default"} type="button" role="option" data-popover-keep-open aria-selected={row.value === current} onClick={() => choose(row)}>
			{row.name && row.name !== row.label ? (
				<span className="flex min-w-0 items-baseline gap-2">
					<span className="shrink-0">{row.name}</span>
					<span className="truncate text-xs text-fg-muted">{row.label}</span>
				</span>
			) : (
				<span className="truncate">{row.label}</span>
			)}
			{row.value === current && <HarnessIcon name="check-check" className="ms-auto size-3 shrink-0" />}
		</button>
	);

	const empty = failed ? t("harness.modelsFailed") : models ? t("harness.noModels") : t("harness.modelsLoading");

	return (
		<div data-testid="harness-model-menu">
				<input
					ref={searchRef}
					type="search"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					onKeyDown={onSearchKey}
					placeholder={t("harness.searchModels")}
					aria-label={t("harness.searchModels")}
					aria-controls={listId}
					className="mb-1 w-full"
				/>
				<div id={listId} role="listbox" aria-label={t("harness.model")}>
					{groups.map((group, index) =>
						group.section ? (
							<div key={`${group.section}-${index}`} role="group" aria-label={group.section}>
								<div className="popover-title" aria-hidden="true">{group.section}</div>
								{group.rows.map(option)}
							</div>
						) : (
							group.rows.map(option)
						),
					)}
					{(failed || !models?.length || rows.length === 0) && <p className="px-2.5 py-2 text-xs text-fg-muted">{empty}</p>}
				</div>
		</div>
	);
}

export default HarnessModelList;
