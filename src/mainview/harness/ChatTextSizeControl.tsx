import { useId, useState } from "react";
import { useT } from "../i18n";
import {
	canStepChatTextScale,
	chatTextScalePercent,
	DEFAULT_CHAT_TEXT_SCALE,
	getChatTextScale,
	resetChatTextScale,
	stepChatTextScale,
	useChatTextScale,
} from "./chat-text-size";
import { POPOVER_TOUCH_TARGET } from "./touch-target";

// The artifact starter's A− / 100% / A+ group, rebuilt over the kit's `.popover button` rule.
const STEP_BUTTON = `!min-h-[30px] !w-auto !justify-center !gap-0 !rounded-lg !px-2.5 !py-1 font-bold aria-disabled:cursor-default aria-disabled:!bg-transparent aria-disabled:!text-fg-muted ${POPOVER_TOUCH_TARGET}`;

/**
 * The dev3 chat's text size, inside the composer's settings panel: one local preference for every dev3 chat.
 * Ends of the range and the default stay focusable (aria-disabled), so a press never drops focus out of the panel.
 * The readout is named by the percent it shows; its title, "reset to 100%", becomes the description.
 */
export function ChatTextSizeControl() {
	const t = useT();
	const scale = useChatTextScale();
	const labelId = useId();
	const scopeId = useId();
	const [announced, setAnnounced] = useState("");
	const percent = chatTextScalePercent(scale);
	const atDefault = scale === DEFAULT_CHAT_TEXT_SCALE;
	// A press at an end or at the default does nothing; otherwise it moves the store and says the new size.
	const act = (change: () => void, allowed: boolean) => {
		if (!allowed) return;
		change();
		setAnnounced(t("harness.textSizeAnnounce", { percent: chatTextScalePercent(getChatTextScale()) }));
	};
	const smaller = canStepChatTextScale(-1, scale);
	const larger = canStepChatTextScale(1, scale);

	return (
		<div className="flex min-w-0 items-center gap-3 px-2.5 pb-1.5 pt-1" data-testid="harness-text-size">
			<div className="min-w-0 flex-1">
				<div id={labelId} className="text-sm text-fg">{t("harness.textSize")}</div>
				<div id={scopeId} className="text-xs text-fg-2 text-pretty">{t("harness.textSizeScope")}</div>
			</div>
			<div
				role="group"
				aria-labelledby={labelId}
				aria-describedby={scopeId}
				className="flex shrink-0 items-center gap-[3px] rounded-[11px] border border-edge bg-base p-[3px]"
			>
				<button
					type="button"
					data-popover-keep-open
					aria-label={t("harness.textSizeSmaller")}
					title={t("harness.textSizeSmaller")}
					aria-disabled={!smaller || undefined}
					onClick={() => act(() => stepChatTextScale(-1), smaller)}
					className={`${STEP_BUTTON} !text-sm-plus`}
					data-testid="harness-text-size-smaller"
				>
					A−
				</button>
				<button
					type="button"
					data-popover-keep-open
					title={t("harness.textSizeReset")}
					aria-disabled={atDefault || undefined}
					onClick={() => act(resetChatTextScale, !atDefault)}
					className={`${STEP_BUTTON} min-w-[4.5ch] !text-xs tabular-nums !text-fg-2`}
					data-testid="harness-text-size-reset"
				>
					{percent}
				</button>
				<button
					type="button"
					data-popover-keep-open
					aria-label={t("harness.textSizeLarger")}
					title={t("harness.textSizeLarger")}
					aria-disabled={!larger || undefined}
					onClick={() => act(() => stepChatTextScale(1), larger)}
					className={`${STEP_BUTTON} !text-base-lg`}
					data-testid="harness-text-size-larger"
				>
					A+
				</button>
			</div>
			<span className="sr-only" aria-live="polite" data-testid="harness-text-size-status">
				{announced}
			</span>
		</div>
	);
}
