import { OPEN_SETTINGS_SECTION_EVENT, type OpenSettingsSectionDetail } from "../state";

/** Settings → Extensions, where an extension is stopped as a whole. */
export function openExtensionSettings(): void {
	window.dispatchEvent(new CustomEvent<OpenSettingsSectionDetail>(OPEN_SETTINGS_SECTION_EVENT, { detail: "extensions" }));
}
