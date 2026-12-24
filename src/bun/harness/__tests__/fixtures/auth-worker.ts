/**
 * The real harness worker with OpenAI's token endpoint moved to the fake: pi has that URL built in. Any other host that is
 * not 127.0.0.1 fails, so no case can reach a real provider.
 */
import { threadId } from "node:worker_threads";

const origin = process.env.CONTRACT_AUTH_ORIGIN;
const real = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
	const url = new URL(input instanceof Request ? input.url : String(input));
	if (url.hostname === "auth.openai.com" && origin) return real(`${origin}${url.pathname}`, init);
	if (url.hostname !== "127.0.0.1") return Promise.reject(new TypeError(`blocked by the test: ${url.hostname}`));
	return real(input as never, init);
}) as typeof fetch;

// Its own copy per thread: `in-memory.ts` runs several of these in one module cache.
const worker = new URL(`../../../workers/harness-worker.ts?thread=${threadId}`, import.meta.url).href;
await import(/* @vite-ignore */ worker);
