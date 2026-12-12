// Entry of the bundled pi chunk (scripts/build-harness-chunk.ts). The deep import reaches past
// pi's `exports` map for the one setter the SDK does not re-export: without node_modules,
// `quickjs-wasi/quickjs.wasm` cannot be resolved, so the worker points codemode at the shipped copy.
export * from "@earendil-works/pi-coding-agent";
export { setEmbeddedQuickJSWasmPath } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/config.js";
// Runs a call the user approved through the session's own tools, outside a model turn (H4b-2a).
export { runToolCall } from "@earendil-works/pi-agent-core";
