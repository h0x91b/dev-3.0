// Entry of the bundled pi chunk (scripts/build-harness-chunk.ts). The deep import reaches past
// pi's `exports` map for the one setter the SDK does not re-export: without node_modules,
// `quickjs-wasi/quickjs.wasm` cannot be resolved, so the worker points codemode at the shipped copy.
export * from "@earendil-works/pi-coding-agent";
export { setEmbeddedQuickJSWasmPath } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/config.js";
// The file storage pi's SettingsManager.create() uses, not re-exported: a turn wraps it to drop code settings.
export { FileSettingsStorage } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/settings-manager.js";
// Runs a call the user approved through the session's own tools, outside a model turn (H4b-2a).
export { runToolCall } from "@earendil-works/pi-agent-core";
// What pi hands `tool_call` handlers: the approval gate hashes it to see that a Run runs what was approved.
export { validateToolArguments } from "@earendil-works/pi-ai";
// The effort levels a model offers, for the composer's Effort control (H8 item 4); pi's fallback when none is set.
export { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
export { DEFAULT_THINKING_LEVEL } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/defaults.js";
// pi-ai loads each OAuth flow by a variable import of a file next to it, which a bundle does not
// have: without this every account sign-in and token refresh fails with "Cannot find module".
export { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
// Bedrock's request code is imported the same way: without this every Bedrock turn fails with
// "Cannot find module …/bedrock-converse-stream.js". Its literal import keeps the AWS SDK unloaded until the first Bedrock request.
export { registerLazyBedrockProvider } from "@earendil-works/pi-ai/lazy-bedrock-provider";
// The worker imports a consented agent part from bytes it has just hashed, through pi's own jiti
// and the modules pi hands extensions: never from a path, so jiti's disk cache never runs instead.
export { createJiti } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/jiti-static-loader.js";
export { VIRTUAL_MODULES } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/virtual-modules.js";
// Estimate the serialized summary request with the same counter pi-ai uses for output headroom.
export { estimateContextTokens as estimateSummaryInput } from "../../../node_modules/@earendil-works/pi-ai/dist/utils/estimate.js";
// How pi itself sizes a session and names a refusal: dev3 checks a whole request with them (`context-guard.ts`).
export { estimateProjectedContextTokens } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/compaction/compaction.js";
export { isContextOverflow } from "@earendil-works/pi-ai";
export { combineUsage } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/usage-totals.js";
// MCP for dev3 chats builds its own transports (no inherited env, nothing re-expanded) and keeps pi off the account
// dir's OAuth store: `harness/mcp-turn.ts`, `decisions/2026/12/21/harness-mcp-servers.md`.
export { McpClient, McpHttpError, StdioTransport, StreamableHttpTransport } from "@earendil-works/pi-mcp";
export { McpOAuthCredentialStore } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/oauth.js";
// The ranking behind pi's own tool search; dev3's searches several queries at once and loads nothing (`harness/tool-discovery.ts`).
export { Bm25Ranker, createToolSearchDocument } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/tool-search/tool.js";
export { InMemoryAuthStorageBackend } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/auth-storage.js";
// pi renews a sign-in only near its stored expiry. dev3 also renews one the provider rejected earlier, under the same
// auth.json lock, and then sends the request once more (`harness/provider-auth.ts`).
export { refreshStoredOAuthCredential } from "../../../node_modules/@earendil-works/pi-ai/dist/auth/resolve.js";
export { resetOpenAICodexWebSocketDebugStats } from "../../../node_modules/@earendil-works/pi-ai/dist/api/openai-codex-responses.js";
export { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
// A turn wraps the session's stream to choose the cache lifetime; unmarked, pi would resolve a summary's sign-in itself (`hour-cache.ts`).
export { markRuntimeStreamFunction } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js";
export { isVirtualModel } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/virtual-models.js";
// A subagent's search on a machine without `rg` and `fd` (`file-search.ts`): which of them pi would find, how it reads a path, and its glob matcher.
export { getToolPath } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/tools-manager.js";
export { resolveToCwd } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/tools/path-utils.js";
export { Minimatch } from "minimatch";
