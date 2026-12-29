import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { memo, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { SUBAGENT_TOOL } from "../../shared/harness-conversation";
import { IMAGE_GEN_TOOL } from "../../shared/image-gen";
import { OFFER_TOOL } from "../../shared/message-offers";
import { PERMISSION_TOOL } from "../../shared/permission-requests";
import { useLocale } from "../i18n";
import { ToolCard, type ToolCardProps } from "../harness/HarnessBlocks";
import { ImageGenCard } from "../harness/ImageGenCard";
import { OfferCard } from "../harness/OfferCard";
import { PermissionCard } from "../harness/PermissionCard";
import { SubagentCard, SubagentLaunch } from "../harness/SubagentCard";
import { CordisContext } from "../plugins/react";
import { SlotErrorBoundary } from "../plugins/SlotHost";
import type { SlotEntry } from "../plugins/slot-registry";
import { frozenCopy, NEVER_RENDERED_TOOLS, type HarnessActions, type HarnessToolCall, type HarnessToolRendererDef } from "./public";
import { getHarnessToolRenderersRegistry, reportItemThrow } from "./registry";
import { useChatActions } from "./reply";

const SLOT = "harnessToolRenderers";

type Chain = readonly SlotEntry<HarnessToolRendererDef>[];

/** dev3's own card for a call: the end of every chain. A `subagent` call says it started its child (H9), a stored offer its button. */
function HostCard(props: ToolCardProps) {
	if (props.name === OFFER_TOOL && props.result?.offerId) {
		return <OfferCard offerId={props.result.offerId} reserve={typeof props.args.message === "string" ? props.args.message : ""} projectId={props.projectId} taskId={props.taskId} />;
	}
	// Held back, or a result dev3 did not write: the ordinary card says what happened.
	if (props.name === IMAGE_GEN_TOOL && (props.state === "running" || props.result?.imageGen)) return <ImageGenCard {...props} />;
	if (props.name === PERMISSION_TOOL && props.result?.offerId) return <PermissionCard cardId={props.result.offerId} projectId={props.projectId} taskId={props.taskId} />;
	if (props.name !== SUBAGENT_TOOL) return <ToolCard {...props} />;
	return props.state === "running" || props.result?.subagentStarted ? <SubagentLaunch {...props} /> : <SubagentCard {...props} />;
}

type Call = Omit<HarnessToolCall, keyof HarnessActions>;

interface ChainProps {
	chain: Chain;
	from: number;
	call: Call;
	host: ToolCardProps;
}

function ToolChain(props: ChainProps): ReactNode {
	const entry = props.chain[props.from];
	return entry ? <ChainStep key={entry.def.id} {...props} entry={entry} /> : <HostCard {...props.host} />;
}

/**
 * One renderer of the chain. A throw, a nullish result or a render crash hands the call to `next()`: an
 * extension can wrap or replace dev3's card, never make a call vanish.
 */
function ChainStep({ entry, ...props }: ChainProps & { entry: SlotEntry<HarnessToolRendererDef> }): ReactNode {
	const { from, call } = props;
	const { actions, pressed } = useChatActions(entry.def.id);
	const next = () => <ToolChain {...props} from={from + 1} />;
	let drawn: unknown;
	try {
		drawn = entry.def.render(Object.freeze({ ...call, ...actions }), next);
	} catch (err) {
		reportItemThrow(SLOT, entry.def, "render() threw", err);
		return next();
	}
	if (drawn === null || drawn === undefined || drawn === false) return next();
	return (
		<SlotErrorBoundary slot={SLOT} itemId={entry.def.id} resetKey={`${entry.def.id}#${call.state}`} fallback={next}>
			<CordisContext.Provider value={entry.ctx}>
				<div data-harness-tool-renderer={entry.def.id} className="min-w-0" {...pressed}>{drawn as never}</div>
			</CordisContext.Provider>
		</SlotErrorBoundary>
	);
}

/** dev3's tool card, through the renderers extensions registered for this tool: in replies and in approval records, never in the approval control. */
export const ToolCardChain = memo(function ToolCardChain(props: ToolCardProps) {
	const registry = getHarnessToolRenderersRegistry();
	const entries = useSyncExternalStore(registry.subscribe, registry.list);
	const [locale] = useLocale();
	const { id, name, args, result, tail, state, projectId, taskId } = props;
	const chain = useMemo(() => (NEVER_RENDERED_TOOLS.has(name) ? [] : entries.filter((entry) => entry.def.tools.includes(name))), [entries, name]);
	const frozenArgs = useMemo(() => (chain.length > 0 ? frozenCopy(args) : null), [chain.length > 0, args]);
	const call = useMemo((): Call | null => frozenArgs && {
		id,
		name,
		args: frozenArgs,
		// The public API has no waiting or aborted state: a held call reads as before (not run when parked, else
		// unfinished), and a call the user aborted as the failed result the model got.
		state: state === "waiting" ? (result?.notRun ? "not-run" : "unfinished") : state === "aborted" ? "failed" : state,
		output: result?.text ?? null,
		isError: result?.isError === true,
		patch: result?.patch ?? null,
		tail: tail ?? null,
		scope: Object.freeze({ projectId, taskId: harnessOwnerTaskId(taskId), locale }),
	}, [frozenArgs, id, name, state, result, tail, projectId, taskId, locale]);
	if (!call) return <HostCard {...props} />;
	return <ToolChain chain={chain} from={0} call={call} host={props} />;
});
