import { Component, Suspense, useEffect, useLayoutEffect, useSyncExternalStore, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import type { Context } from "cordis";
import { CordisContext } from "./react";
import { failedExtensionForItem, getPluginsSnapshot, isExtensionItem, itemRunning, reportSlotItemFailure, reportSlotItemRendered, subscribePlugins } from "./runtime";
import type { SlotEntry, SlotItem } from "./slot-registry";
import { noteFinished } from "./tripwire";
import { reportRenderCrash } from "../report-render-crash";

/** What a replace slot shows: one component, rendered under its plugin's context. */
export interface ReplaceSlotItem extends SlotItem {
	component: ComponentType<{ ctx: Context }>;
}

/** A component rendered under the context of the plugin that registered it. */
export function SlotComponent({ ctx, component: Item }: { ctx: Context; component: ComponentType<{ ctx: Context }> }) {
	return (
		<CordisContext.Provider value={ctx}>
			<Item ctx={ctx} />
		</CordisContext.Provider>
	);
}

/**
 * Stands before and after an extension's item. React runs siblings in order, in the render and in both effect
 * phases, so a loop in the item's own components leaves the tripwire's note behind.
 */
function RunMark({ itemId, start }: { itemId: string; start: boolean }) {
	const mark = () => {
		if (start) itemRunning(itemId);
		else noteFinished();
	};
	mark();
	useLayoutEffect(mark);
	useEffect(mark);
	return null;
}

interface BoundaryProps {
	/** Names the slot in the console. */
	slot: string;
	/** A new key resets the boundary: picking another item is a retry. */
	resetKey: string;
	/** The item it isolates, when `resetKey` is not that item's id; an extension's crash is reported to its failure state. */
	itemId?: string;
	fallback: (error: Error) => ReactNode;
	/** Shown while an extension's item suspends: an async component never settles, and must not take the screen with it. */
	pending?: () => ReactNode;
	/** Runs after the console line, for crashes that must also reach diagnostics. */
	onCatch?: (error: Error, info: ErrorInfo) => void;
	children: ReactNode;
}

/** Catches one slot item's render error and shows `fallback` instead, until `resetKey` changes. */
export class SlotErrorBoundary extends Component<BoundaryProps, { error: Error | null; resetKey: string }> {
	state = { error: null as Error | null, resetKey: this.props.resetKey };

	static getDerivedStateFromError(error: Error) {
		return { error };
	}

	static getDerivedStateFromProps(props: BoundaryProps, state: { error: Error | null; resetKey: string }) {
		return props.resetKey === state.resetKey ? null : { error: null, resetKey: props.resetKey };
	}

	componentDidMount() {
		this.reportRendered();
	}

	componentDidUpdate() {
		this.reportRendered();
	}

	/** Runs after the children committed, so an item that threw on its way in never counts as drawn. */
	private reportRendered() {
		if (!this.state.error) reportSlotItemRendered(this.props.itemId ?? this.props.resetKey);
	}

	componentDidCatch(error: Error, info: ErrorInfo) {
		noteFinished();
		console.error(`[slots] ${this.props.slot} item ${this.props.itemId ?? (this.props.resetKey || "(fallback)")} crashed:`, error, info.componentStack);
		reportSlotItemFailure(this.props.slot, this.props.itemId ?? this.props.resetKey, "render", "", error);
		this.props.onCatch?.(error, info);
	}

	render() {
		if (this.state.error) return this.props.fallback(this.state.error);
		const itemId = this.props.itemId ?? this.props.resetKey;
		if (!isExtensionItem(itemId)) return this.props.children;
		return (
			<Suspense fallback={this.props.pending?.() ?? null}>
				<RunMark itemId={itemId} start />
				{this.props.children}
				<RunMark itemId={itemId} start={false} />
			</Suspense>
		);
	}
}

function SlotNotice({ children, action, compact }: { children: ReactNode; action?: { label: string; onClick: () => void }; compact: boolean }) {
	return (
		<div
			role="alert"
			className={`${compact ? "mx-2 px-2 py-1.5 flex-wrap gap-x-3 gap-y-1" : "mx-6 px-3 py-2 gap-3"} mt-2 shrink-0 rounded-lg bg-danger/10 text-danger text-xs flex items-center`}
		>
			<span>{children}</span>
			{action && (
				<button type="button" onClick={action.onClick} className="ml-auto shrink-0 rounded-md underline underline-offset-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60">
					{action.label}
				</button>
			)}
		</div>
	);
}

/** In a `fill` host the content takes what the notice leaves, instead of overflowing by its height. */
function FillBox({ fill, children }: { fill: boolean; children: ReactNode }) {
	return fill ? <div className="flex min-h-0 flex-1 flex-col">{children}</div> : <>{children}</>;
}

export interface SlotHostProps<Item extends ReplaceSlotItem> {
	/** The slot's name, for the console. */
	slot: string;
	/** The item the user chose; it may not be registered (yet, or ever). */
	requestedId: string;
	/** The entry to show, or none while the built-ins have not registered yet. */
	active: SlotEntry<Item> | undefined;
	/** The undisableable built-in, shown until `active` exists and whenever it crashes. */
	fallback: ReactNode;
	/** False holds the content back (the notice still shows), e.g. while the host's data loads. */
	ready?: boolean;
	/** Shown above the fallback when the active item crashed; the saved choice stays. */
	crashedMessage: ReactNode;
	/** Shown alone when the fallback crashed too, so the error stops here instead of at the app root. */
	builtinCrashedMessage: ReactNode;
	/** Shown when the requested item's extension failed to load. */
	failedMessage: (extensionName: string) => ReactNode;
	/** Where the notices send the user, e.g. the Extensions settings. */
	manageAction?: { label: string; onClick: () => void };
	/**
	 * For a host whose content is `h-full` inside a flex column (a screen body, a sidebar): the slot
	 * becomes a flex column itself, so a notice shrinks the content instead of clipping its bottom.
	 */
	fill?: boolean;
	/** Tighter notice margins for a narrow host, e.g. a 200–240px sidebar column. */
	compactNotice?: boolean;
}

/**
 * A replace slot: exactly one implementation on screen. A crash or a failed
 * extension shows the built-in fallback under a notice and never rewrites the
 * user's choice (spec §4.1): one bad render must not change a preference.
 */
export function SlotHost<Item extends ReplaceSlotItem>({
	slot,
	requestedId,
	active,
	fallback,
	ready = true,
	crashedMessage,
	builtinCrashedMessage,
	failedMessage,
	manageAction,
	fill = false,
	compactNotice = false,
}: SlotHostProps<Item>) {
	const plugins = useSyncExternalStore(subscribePlugins, getPluginsSnapshot);
	const failedExtension = active?.def.id === requestedId ? null : failedExtensionForItem(plugins, requestedId);
	const body = (
		<>
			{failedExtension && (
				<SlotNotice action={manageAction} compact={compactNotice}>
					{failedMessage(failedExtension)}
				</SlotNotice>
			)}
			{ready && (
				<SlotErrorBoundary
					slot={slot}
					resetKey={active?.def.id ?? ""}
					fallback={() => (
						// The built-in is its own fallback, so a crash of the built-in lands here twice.
						<SlotErrorBoundary
							slot={slot}
							resetKey={`fallback of ${active?.def.id || "(none)"}`}
							fallback={() => <SlotNotice compact={compactNotice}>{builtinCrashedMessage}</SlotNotice>}
							onCatch={(error, info) => reportRenderCrash(error, info.componentStack ?? null, `Built-in ${slot} item crashed: ${error.message || String(error)}`)}
						>
							<SlotNotice compact={compactNotice}>{crashedMessage}</SlotNotice>
							<FillBox fill={fill}>{fallback}</FillBox>
						</SlotErrorBoundary>
					)}
				>
					{/* Until the built-ins register (a cold start's first frames), the fallback
					    renders as the same component type, so the hand-over keeps its state. */}
					<FillBox fill={fill}>{active ? <SlotComponent ctx={active.ctx} component={active.def.component} /> : fallback}</FillBox>
				</SlotErrorBoundary>
			)}
		</>
	);
	return <FillBox fill={fill}>{body}</FillBox>;
}
