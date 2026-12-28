import type { KeyboardEvent } from "react";
import { useT } from "../i18n";

export type RemoteAccessTab = "mesh" | "browser";

const TABS = ["mesh", "browser"] as const;
const STORAGE_KEY = "dev3-remote-access-tab";

export const loadRemoteAccessTab = (): RemoteAccessTab => (localStorage.getItem(STORAGE_KEY) === "mesh" ? "mesh" : "browser");

/** The two ways out of this machine: the person's other dev3 machines, or any browser. */
export default function RemoteAccessTabs({ tab, onSelect }: { tab: RemoteAccessTab; onSelect: (tab: RemoteAccessTab) => void }) {
	const t = useT();
	function select(next: RemoteAccessTab) {
		localStorage.setItem(STORAGE_KEY, next);
		onSelect(next);
	}
	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
		event.preventDefault();
		const next = tab === "mesh" ? "browser" : "mesh";
		select(next);
		event.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
	}
	return (
		<div role="tablist" aria-label={t("mesh.tabs")} className="flex gap-1 p-1 mt-4 rounded-lg bg-base border border-edge" onKeyDown={onKeyDown}>
			{TABS.map((id) => (
				<button
					key={id}
					type="button"
					role="tab"
					data-tab={id}
					aria-selected={tab === id}
					tabIndex={tab === id ? 0 : -1}
					onClick={() => select(id)}
					className={`flex-1 px-3 py-1.5 text-sm rounded-md transition-colors ${tab === id ? "bg-elevated text-fg font-medium" : "text-fg-3 hover:text-fg"}`}
				>
					{t(id === "mesh" ? "mesh.tab" : "mesh.browserTab")}
				</button>
			))}
		</div>
	);
}
