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
}

/** The composer's model picker: a UI kit popover menu with a filter, which also takes a typed provider/id. */
function HarnessModelMenu({ model, models, failed, onOpen, onChange, triggerClassName = "" }: HarnessModelMenuProps) {
	const t = useT();
	const [query, setQuery] = useState("");
	const { triggerRef, panelRef, close } = usePopover({ onOpen: () => { setQuery(""); onOpen(); } });
	const listId = useId();
	const current = model ? modelValue(model) : "";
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

	const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key !== "Enter" || event.nativeEvent.isComposing || rows.length === 0) return;
		event.preventDefault();
		choose(rows[0]);
	};

	const empty = failed ? t("harness.modelsFailed") : models ? t("harness.noModels") : t("harness.modelsLoading");
	let lastSection: string | undefined;

	return (
		<>
			<button
				ref={triggerRef}
				type="button"
				aria-label={t("harness.model")}
				className={`flex min-w-0 max-w-full items-center gap-1.5 text-xs ${triggerClassName}`}
				data-testid="harness-model-trigger"
			>
				<span className="truncate">{current || t("harness.modelDefault")}</span>
				<span aria-hidden className="popover-caret text-fg-muted">▾</span>
			</button>
			<div ref={panelRef} className="popover" data-testid="harness-model-menu">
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
					{rows.map((row) => {
						const heading = row.section && row.section !== lastSection ? row.section : null;
						lastSection = row.section;
						return (
							<div key={row.value || "default"} role="presentation">
								{heading && <div className="popover-title" role="presentation">{heading}</div>}
								<button type="button" role="option" aria-selected={row.value === current} onClick={() => choose(row)}>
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
							</div>
						);
					})}
					{(failed || !models?.length || rows.length === 0) && <p className="px-2.5 py-2 text-xs text-fg-muted">{empty}</p>}
				</div>
			</div>
		</>
	);
}

export default HarnessModelMenu;
