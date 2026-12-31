import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef } from "react";
import type { HarnessModelRef } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { overlayKit } from "../ui-kit/usePopover";
import { HarnessIcon } from "./HarnessIcon";
import { type ModelEntry, onlyOnApiKey } from "./model-routes";

function parseModel(value: string): HarnessModelRef | null {
	const slash = value.indexOf("/");
	return slash > 0 && slash < value.length - 1 ? { provider: value.slice(0, slash), id: value.slice(slash + 1) } : null;
}

interface Row {
	key: string;
	label: string;
	/** Beside the label: the provider and id it runs under. */
	detail?: string;
	section?: string;
	/** Every provider/id it runs under, on any account. */
	refs: string[];
	checked: boolean;
	/** Picking it asks for an account first. */
	asks: boolean;
	/** Only an API key runs it. */
	apiKey?: boolean;
	pick: () => void;
}

interface HarnessModelListProps {
	/** The listed accounts' models, in the order to show them. */
	entries: readonly ModelEntry[];
	/** The chat's model; null while it runs its account's default. */
	currentKey: string | null;
	/** "Account default" of the chat's account; absent when it has none. */
	accountDefault: { label: string; inForce: boolean; pick: () => void } | null;
	asks: (entry: ModelEntry) => boolean;
	/** Models of several accounts are listed: each that only an API key runs says so. */
	marksApiKey: boolean;
	onPick: (entry: ModelEntry) => void;
	/** A typed provider/id no account lists; absent when the chat has no account to try it on. */
	onTyped?: (model: HarnessModelRef) => void;
	query: string;
	onQuery: (query: string) => void;
	/** Enter with nothing typed: keep the model and leave the list. */
	onCancel: () => void;
	/** What stands in for the rows while there are none. */
	empty: string;
	/** Which accounts are still read or could not be. */
	children?: ReactNode;
}

/** The settings chip's model view: a filter over the listed accounts' models, which also takes a typed provider/id. */
function HarnessModelList({ entries, currentKey, accountDefault, asks, marksApiKey, onPick, onTyped, query, onQuery, onCancel, empty, children }: HarnessModelListProps) {
	const t = useT();
	const searchRef = useRef<HTMLInputElement>(null);
	const listId = useId();
	useEffect(() => searchRef.current?.focus(), []);
	// The list arrives after the panel opened: the kit sized the panel to what it held then.
	useEffect(() => overlayKit().scheduleReposition(), [entries, query]);

	const listed: Row[] = [
		...(accountDefault ? [{ key: "", label: accountDefault.label, refs: [], checked: accountDefault.inForce, asks: false, pick: accountDefault.pick }] : []),
		...entries.map((entry) => ({
			key: entry.key,
			label: entry.label,
			detail: `${entry.option.provider}/${entry.option.id}`,
			section: entry.section,
			refs: entry.routes.map(({ option }) => `${option.provider}/${option.id}`),
			checked: entry.key === currentKey,
			asks: asks(entry),
			apiKey: marksApiKey && onlyOnApiKey(entry),
			pick: () => onPick(entry),
		})),
	];
	const text = query.trim();
	const lower = text.toLowerCase();
	const filtered = lower ? listed.filter((row) => [row.label, ...row.refs].join(" ").toLowerCase().includes(lower)) : listed;
	const typed = onTyped ? parseModel(text) : null;
	const typedIsNew = typed !== null && !listed.some((row) => row.refs.includes(text));
	const rows: Row[] = [...filtered, ...(typedIsNew ? [{ key: `typed:${text}`, label: text, refs: [text], checked: false, asks: false, pick: () => onTyped?.(typed) }] : [])];

	// The checked default is in force already; a checked model may still have to move to an account that has it.
	const choose = (row: Row) => (row.checked && !row.key ? onCancel() : row.pick());

	// Enter commits what was typed: the exact row, then the typed provider/id, then the first match.
	// An empty filter keeps the model, so opening the menu and pressing Enter changes nothing.
	const enterRow = (): Row | undefined => {
		if (!lower) return undefined;
		const exact = rows.find((row) => row.label.toLowerCase() === lower || row.refs.some((ref) => ref.toLowerCase() === lower));
		return exact ?? (typedIsNew ? rows[rows.length - 1] : filtered[0]);
	};

	const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
		event.preventDefault();
		const row = enterRow();
		if (row) choose(row);
		else if (!lower) onCancel();
	};

	// One section per provider, in the order each first appears: a provider the order interleaves with
	// another still gets a single header (review 2678 D1).
	const groups: { section?: string; rows: Row[] }[] = [];
	for (const row of rows) {
		const same = groups.find((group) => group.section === row.section);
		if (same) same.rows.push(row);
		else groups.push({ section: row.section, rows: [row] });
	}
	const option = (row: Row) => (
		<button key={row.key || "default"} type="button" role="option" data-popover-keep-open data-model-row={row.key} aria-selected={row.checked} onClick={() => choose(row)}>
			<span className="flex min-w-0 items-baseline gap-2">
				<span className="shrink-0">{row.label}</span>
				{row.detail && row.detail !== row.label && <span className="truncate text-xs text-fg-muted">{row.detail}</span>}
				{row.apiKey && <span className="shrink-0 rounded bg-raised px-1 py-px text-micro text-fg-3">API</span>}
			</span>
			{row.checked ? <HarnessIcon name="check-check" className="ms-auto size-3 shrink-0" /> : row.asks && <span aria-hidden className="ms-auto w-3 shrink-0 text-center text-fg-2">›</span>}
		</button>
	);

	return (
		<div data-testid="harness-model-menu">
			<input
				ref={searchRef}
				type="search"
				value={query}
				onChange={(event) => onQuery(event.target.value)}
				onKeyDown={onSearchKey}
				placeholder={t("harness.searchModels")}
				aria-label={t("harness.searchModels")}
				aria-controls={listId}
				className="mb-1 w-full"
			/>
			<div id={listId} role="listbox" aria-label={t("harness.model")}>
				{groups.map((group) =>
					group.section ? (
						<div key={group.section} role="group" aria-label={group.section}>
							<div className="popover-title" aria-hidden="true">{group.section}</div>
							{group.rows.map(option)}
						</div>
					) : (
						group.rows.map(option)
					),
				)}
				{(entries.length === 0 || rows.length === 0) && <p className="px-2.5 py-2 text-xs text-fg-muted">{empty}</p>}
			</div>
			{children}
		</div>
	);
}

export default HarnessModelList;
