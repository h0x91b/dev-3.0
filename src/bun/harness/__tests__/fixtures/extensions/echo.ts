// Imports `Type` as pi 1.7 documents it: proves the chunk's embedded virtual modules resolve (esbuild, not bun build).
import { Type } from "typebox";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const contractEcho = defineTool({
	name: "contract_echo",
	label: "Contract echo",
	description: "Echo text back",
	parameters: Type.Object({ text: Type.String() }),
	async execute(_id, params) {
		return { content: [{ type: "text", text: `contract-echo:${params.text}` }], details: {} };
	},
});

export default function (pi: ExtensionAPI) {
	pi.registerTool(contractEcho);
	// A prompt this command consumes starts no run (design Investigation §1).
	pi.registerCommand("hello", { description: "Handled without a run", handler: async () => {} });
}
