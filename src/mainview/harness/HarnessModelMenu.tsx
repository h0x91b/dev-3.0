import { useEffect, useId, useState, type KeyboardEvent } from "react";
import type { HarnessModelOption, HarnessModelRef } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { overlayKit, usePopover } from "../ui-kit/usePopover";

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

interface HarnessModelMenuProps {
	/** The task's model; null is the account's default. */
	model: HarnessModelRef | null;
	/** The account's models as last listed; null until a list arrives. */
	models: HarnessModelOption[] | null;
	failed: boolean;
	/** Each open lists the models again. */
	onOpen: () => void;
	onChange: (model: HarnessModelRef | null) => void;
	/** Classes for the trigger, such as a larger touch target. */
	triggerClassName?: string;
	/** Each new value opens the menu (the composer's `/model`). */
	openSignal?: number;
}

/** The composer's model picker: a UI kit popover menu with a filter, which also takes a typed provider/id. */
function HarnessModelMenu({ model, models, failed, onOpen, onChange, triggerClassName = "", openSignal = 0 }: HarnessModelMenuProps) {
	const t = useT();
	const [query, setQuery] = useState("");
	const { triggerRef, panelRef, close } = usePopover({ haspopup: "listbox", onOpen: () => { setQuery(""); onOpen(); } });
	const listId = useId();
	const panelId = useId();
	const current = model ? modelValue(model) : "";
	useEffect(() => {
		if (openSignal > 0 && triggerRef.current?.getAttribute("aria-expanded") !== "true") triggerRef.current?.click();
	}, [openSignal]);
	// The list arrives after the menu opened: the kit sized the panel to what it held then.
	useEffect(() => overlayKit().scheduleReposition(), [models, failed, query]);

	const listed: Row[] = [
		{ value: "", model: null, label: t("harness.modelDefault") },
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
		close();
		if (row.value !== current) onChange(row.model);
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
		else close();
	};

	const groups: { section?: string; rows: Row[] }[] = [];
	for (const row of rows) {
		const last = groups[groups.length - 1];
		if (last && last.section === row.section) last.rows.push(row);
		else groups.push({ section: row.section, rows: [row] });
	}
	const option = (row: Row) => (
		<button key={row.value || "default"} type="button" role="option" aria-selected={row.value === current} onClick={() => choose(row)}>
			{row.name && row.name !== row.label ? (
				<span className="flex min-w-0 items-baseline gap-2">
					<span className="shrink-0">{row.name}</span>
					<span className="truncate text-xs text-fg-muted">{row.label}</span>
				</span>
			) : (
				<span className="truncate">{row.label}</span>
			)}
			{row.value === current && <span aria-hidden className="ms-auto">✓</span>}
		</button>
	);

	const empty = failed ? t("harness.modelsFailed") : models ? t("harness.noModels") : t("harness.modelsLoading");

	return (
		<>
			<button
				ref={triggerRef}
				type="button"
				aria-label={t("harness.model")}
				aria-controls={panelId}
				className={`flex min-w-0 max-w-full items-center gap-1.5 text-xs ${triggerClassName}`}
				data-testid="harness-model-trigger"
			>
				<span className="truncate">{current || t("harness.modelDefault")}</span>
				<span aria-hidden className="popover-caret text-fg-muted">▾</span>
			</button>
			<div ref={panelRef} id={panelId} className="popover" data-testid="harness-model-menu">
				<input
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
		</>
	);
}

export default HarnessModelMenu;
