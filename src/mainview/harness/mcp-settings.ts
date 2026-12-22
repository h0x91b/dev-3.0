import { OPEN_SETTINGS_SECTION_EVENT, type OpenSettingsSectionDetail } from "../state";

/** The MCP servers list in Settings → Extensions. */
export const MCP_SETTINGS_ANCHOR = "harness-mcp-servers";

export function openMcpSettings(): void {
	window.dispatchEvent(new CustomEvent<OpenSettingsSectionDetail>(OPEN_SETTINGS_SECTION_EVENT, { detail: { section: "extensions", anchor: MCP_SETTINGS_ANCHOR } }));
}
