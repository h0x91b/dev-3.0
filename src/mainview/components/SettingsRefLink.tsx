import type { MouseEvent } from "react";
import { useT } from "../i18n";
import { useIsControlHidden } from "../hooks/useIsControlHidden";
import { OPEN_SETTINGS_SECTION_EVENT, type OpenSettingsSectionDetail } from "../state";
import { settingsPlace } from "../settings-refs";
import { REF_CHIP_CLASS } from "./TaskRefText";

/** One `<settings:NAME>`: a chip that opens that place in Settings. A name with no place there stays text, never a dead button. */
export function SettingsRefLink({ name }: { name: string }) {
	const t = useT();
	const keyboardHidden = useIsControlHidden("keyboard-shortcut-editor");
	const place = settingsPlace(name);
	if (!place) return <>{`settings:${name}`}</>;
	const path = place.path(t);
	// Simplified Mode takes this one page out of Settings.
	if (place.category === "keyboard" && keyboardHidden) return <>{path}</>;
	const onClick = (event: MouseEvent) => {
		event.preventDefault();
		event.stopPropagation();
		window.dispatchEvent(new CustomEvent<OpenSettingsSectionDetail>(OPEN_SETTINGS_SECTION_EVENT, { detail: place.target }));
	};
	return (
		<button type="button" onClick={onClick} className={`${REF_CHIP_CLASS} settings-ref text-start`} aria-label={t("settingsRef.open", { path })} data-settings-ref={name}>
			{path}
		</button>
	);
}
