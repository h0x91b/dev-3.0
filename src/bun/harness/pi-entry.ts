// Entry of the bundled pi chunk (scripts/build-harness-chunk.ts). The deep import reaches past
// pi's `exports` map for the one setter the SDK does not re-export: without node_modules,
// `quickjs-wasi/quickjs.wasm` cannot be resolved, so the worker points codemode at the shipped copy.
export * from "@earendil-works/pi-coding-agent";
export { setEmbeddedQuickJSWasmPath } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/config.js";
// The file storage pi's SettingsManager.create() uses, not re-exported: a turn wraps it to drop code settings.
export { FileSettingsStorage } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/settings-manager.js";
// Runs a call the user approved through the session's own tools, outside a model turn (H4b-2a).
export { runToolCall } from "@earendil-works/pi-agent-core";
// pi-ai loads each OAuth flow by a variable import of a file next to it, which a bundle does not
// have: without this every account sign-in and token refresh fails with "Cannot find module".
export { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
