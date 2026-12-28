import { OPEN_SETTINGS_SECTION_EVENT, type OpenSettingsSectionDetail } from "../state";

/** The MCP servers list on dev3 Agent's page in Settings → Agents. */
export const MCP_SETTINGS_ANCHOR = "harness-mcp-servers";

export function openMcpSettings(): void {
	window.dispatchEvent(new CustomEvent<OpenSettingsSectionDetail>(OPEN_SETTINGS_SECTION_EVENT, { detail: { section: "agents", anchor: MCP_SETTINGS_ANCHOR } }));
}
