import type { SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { signedInModels } from "./account-dir";
import { newerFirst } from "./chatgpt-catalog";
import { fitCut, summarizeInParts, summaryTooLarge } from "./summary-parts";
import type { ExtensionFactory, PiModule } from "./turn";

type Runtime = Awaited<ReturnType<PiModule["ModelRuntime"]["create"]>>;
type Session = Awaited<ReturnType<PiModule["createAgentSession"]>>["session"];
type Model = Parameters<PiModule["compact"]>[1];
type Route = Pick<Model, "id" | "api" | "baseUrl" | "provider">;

export function newestLuna<M extends Route>(active: Route, models: readonly M[]): M | undefined {
	if (active.api === "pi-virtual") return undefined;
	return models.filter((model) =>
		model.provider === active.provider && model.api === active.api && model.baseUrl === active.baseUrl &&
		/^gpt-6(?:\.\d+)*-luna$/.test(model.id),
	).sort(newerFirst)[0];
}

export function fitsLuna(model: Pick<Model, "maxTokens" | "contextWindow">, input: number): boolean {
	const output = 16_384;
	return model.maxTokens >= output && input + Math.max(4096, Math.ceil(input * 0.15)) + output <= model.contextWindow;
}

// Pi skips file lists on hook-generated checkpoints. Restore our own before either route summarizes again.
function restoreFiles({ branchEntries, preparation }: SessionBeforeCompactEvent): void {
	for (let i = branchEntries.length - 1; i >= 0; i--) {
		const entry = branchEntries[i];
		if (entry.type !== "compaction") continue;
		const details = entry.details as { dev3Luna?: unknown; dev3Parts?: unknown; readFiles?: unknown; modifiedFiles?: unknown } | undefined;
		if (!entry.fromHook || (typeof details?.dev3Luna !== "string" && typeof details?.dev3Parts !== "number")) return;
		for (const [files, target] of [[details.readFiles, preparation.fileOps.read], [details.modifiedFiles, preparation.fileOps.edited]] as const) {
			if (Array.isArray(files)) for (const file of files) if (typeof file === "string") target.add(file);
		}
		return;
	}
}

/**
 * `mayExceed`: the model's window may be above what its provider really takes, so no summary request relies on it. A chat
 * that ran on such a model may also be too large for the one it switched to; every other chat keeps pi's own requests.
 */
export function lunaCompaction(pi: PiModule, runtime: Runtime, session: () => Session | undefined, mayExceed: (model: { provider: string; id: string }) => boolean = () => false): ExtensionFactory {
	return (ext) => {
		ext.on("session_before_compact", async (event, ctx) => {
			restoreFiles(event);
			const { preparation: { messagesToSummarize, turnPrefixMessages, previousSummary, firstKeptEntryId, tokensBefore, fileOps } } = event;
			// Only removed discussions were left to summarize (`discussion-cleanup.ts`): nothing to ask a model for.
			if (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0) {
				const modified = [...new Set([...fileOps.written, ...fileOps.edited])].sort();
				return { compaction: { summary: previousSummary ?? "There is no earlier work to carry over.", firstKeptEntryId, tokensBefore, details: { readFiles: [...fileOps.read].filter((path) => !modified.includes(path)).sort(), modifiedFiles: modified, dev3Parts: 0 } } };
			}
			const live = session();
			if (!live || !ctx.model || ctx.model.api === "pi-virtual") return;
			const newest = newestLuna(ctx.model, runtime.getAvailableSnapshot());
			const luna = newest && newest.id !== ctx.model.id && signedInModels([newest], (id) => runtime.getProviderAuthStatus(id)).length ? newest : undefined;
			const { signal, customInstructions } = event;
			const exceeds = mayExceed(ctx.model);
			const large = exceeds || event.branchEntries.some((entry) => entry.type === "message" && entry.message.role === "assistant" && mayExceed({ provider: entry.message.provider, id: entry.message.model }));
			const preparation = large ? fitCut(pi, event.preparation, event.branchEntries, ctx.model.contextWindow, exceeds) : event.preparation;
			if (!preparation) return { cancel: true };
			if (large && (preparation !== event.preparation || summaryTooLarge(pi, preparation, ctx.model, exceeds))) {
				const result = await summarizeInParts(pi, preparation, luna ? [luna, ctx.model] : [ctx.model], { signal, customInstructions, thinkingLevel: live.thinkingLevel, stream: live.agent.streamFunction });
				if (signal.aborted) return { cancel: true };
				// Nothing worked: pi's own single summary is the last try, and its error is the one the user reads.
				return result ? { compaction: result } : undefined;
			}
			if (!luna) return;
			try {
				// Use the session's account-bound stream. Pi still owns serialization, split turns, usage and persistence.
				const result = await pi.compact(preparation, luna, undefined, undefined, customInstructions, signal, live.thinkingLevel,
					async (model, context, options) => {
						signal.throwIfAborted();
						if (!fitsLuna(model, pi.estimateSummaryInput(context).tokens)) throw new Error("Summary exceeds Luna's window");
						const stream = await live.agent.streamFunction(model, context, { ...options, maxRetries: 0 });
						const response = await stream.result();
						if (response.stopReason !== "stop" || !response.content.some((part) => part.type === "text" && part.text.trim())) {
							throw new Error("Incomplete Luna summary");
						}
						return stream;
					});
				if (signal.aborted) return { cancel: true };
				return { compaction: { ...result, details: { ...(result.details as object), dev3Luna: luna.id } } };
			} catch {
				// One Luna attempt per part. Returning nothing lets pi use the selected model and its normal recovery policy.
				if (signal.aborted) return { cancel: true };
			}
		});
	};
}
