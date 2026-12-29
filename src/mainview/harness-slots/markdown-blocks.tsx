import { useMemo, useSyncExternalStore, type ComponentType } from "react";
import { CodeBlock, type CustomRenderer, type CustomRendererProps } from "streamdown";
import { ReplyCodeFrame } from "../components/pr-review/reply-blocks";
import { useLocale } from "../i18n";
import { CordisContext } from "../plugins/react";
import { SlotErrorBoundary } from "../plugins/SlotHost";
import type { SlotEntry } from "../plugins/slot-registry";
import type { HarnessActions, HarnessCodeBlock, HarnessMarkdownBlockDef, HarnessScope } from "./public";
import { getHarnessMarkdownBlocksRegistry, reportItemThrow } from "./registry";
import { useChatActions } from "./reply";

const SLOT = "harnessMarkdownBlocks";

type Chain = readonly SlotEntry<HarnessMarkdownBlockDef>[];

/** What the reply draws for a fence nobody renders: its framed code block, no line numbers. */
function PlainCodeBlock({ code, language, isIncomplete }: CustomRendererProps) {
	return (
		<ReplyCodeFrame code={code} language={language}>
			<CodeBlock code={code} language={language} isIncomplete={isIncomplete} lineNumbers={false} />
		</ReplyCodeFrame>
	);
}

type Block = Omit<HarnessCodeBlock, keyof HarnessActions>;

interface ChainProps {
	chain: Chain;
	from: number;
	block: Block;
	fence: CustomRendererProps;
	Tail: ComponentType<CustomRendererProps>;
}

/**
 * Each renderer for this language in turn: a throw or a null passes the block on, a render crash falls to the
 * rest of the chain, and the end of the chain is dev3's own renderer for the language, else the plain code block.
 */
function CodeBlockChain(props: ChainProps) {
	const { chain, from, fence, Tail } = props;
	return from < chain.length ? <ChainStep key={chain[from].def.id} {...props} entry={chain[from]} /> : <Tail {...fence} />;
}

function ChainStep({ entry, ...props }: ChainProps & { entry: SlotEntry<HarnessMarkdownBlockDef> }) {
	const { block, from } = props;
	const { actions, pressed } = useChatActions(entry.def.id);
	const next = () => <CodeBlockChain {...props} from={from + 1} />;
	let drawn: unknown;
	try {
		drawn = entry.def.render(Object.freeze({ ...block, ...actions }));
	} catch (err) {
		reportItemThrow(SLOT, entry.def, "render() threw", err);
		return next();
	}
	if (drawn === null || drawn === undefined || drawn === false) return next();
	return (
		<SlotErrorBoundary slot={SLOT} itemId={entry.def.id} resetKey={`${entry.def.id}#${block.complete}`} fallback={next}>
			<CordisContext.Provider value={entry.ctx}>
				<div data-harness-block={entry.def.id} className="my-2 min-w-0" {...pressed}>{drawn as never}</div>
			</CordisContext.Provider>
		</SlotErrorBoundary>
	);
}

const NO_BUILTINS: readonly CustomRenderer[] = [];
let generation = 0;
const generations = new WeakMap<readonly unknown[], number>();

/**
 * Streamdown renderers for the fence languages extensions registered, plus dev3's own `builtins`. An extension
 * that registered a builtin's language draws first and the builtin ends its chain, so a trusted extension can
 * replace a chart without losing it when the extension passes. `key` changes whenever the set does: Streamdown
 * holds on to the renderers it was mounted with.
 */
export function useHarnessCodeRenderers(projectId: string, taskId: string, Markdown: ComponentType<{ body: string }>, enabled = true, builtins: readonly CustomRenderer[] = NO_BUILTINS): { renderers: CustomRenderer[] | undefined; key: string } {
	const registry = getHarnessMarkdownBlocksRegistry();
	const entries = useSyncExternalStore(registry.subscribe, registry.list);
	const [locale] = useLocale();
	return useMemo(() => {
		if (!enabled || entries.length === 0) return { renderers: builtins.length ? [...builtins] : undefined, key: "" };
		let version = generations.get(entries);
		if (version === undefined) generations.set(entries, (version = ++generation));
		const scope: HarnessScope = Object.freeze({ projectId, taskId, locale });
		const byLanguage = new Map<string, SlotEntry<HarnessMarkdownBlockDef>[]>();
		for (const entry of entries) {
			for (const language of entry.def.languages) byLanguage.set(language, [...(byLanguage.get(language) ?? []), entry]);
		}
		const tails = new Map(builtins.flatMap((builtin) => [builtin.language].flat().map((language) => [language, builtin.component] as const)));
		const extended = [...byLanguage].map(([language, chain]): CustomRenderer => {
			const Tail = tails.get(language) ?? PlainCodeBlock;
			return {
				language,
				component: (fence: CustomRendererProps) => {
					const block: Block = { code: fence.code, language, meta: fence.meta ?? null, complete: !fence.isIncomplete, scope, Markdown };
					return <CodeBlockChain chain={chain} from={0} block={block} fence={fence} Tail={Tail} />;
				},
			};
		});
		const untaken = builtins.filter((builtin) => ![builtin.language].flat().some((language) => byLanguage.has(language)));
		return { renderers: [...extended, ...untaken], key: `${version}:${locale}` };
	}, [enabled, entries, projectId, taskId, locale, Markdown, builtins]);
}
