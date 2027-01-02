import { type RefObject, useEffect, useState } from "react";
import Tooltip from "../components/Tooltip";
import { useT } from "../i18n";
import { matchesShortcut, paletteShortcutKeys } from "../keymap";
import { isMac, isRemote } from "../utils/platform";
import { HarnessIcon } from "./HarnessIcon";
import { isKeyInChat } from "./key-in-chat";
import { COMPOSER_ROW_GAP, HIT_ICON, ROUND_HIT_TARGET } from "./touch-target";
import type { JumpSide } from "./user-jump";

const SIDES = {
	previous: { shortcut: "harness-previous-own-message", icon: "chevron-up", label: "harness.previousOwnMessage" },
	next: { shortcut: "harness-next-own-message", icon: "chevron-down", label: "harness.nextOwnMessage" },
} as const;
/** A quick answer shows no waiting state at all. */
const BUSY_MS = 200;

interface UserJumpProps {
	viewRef: RefObject<HTMLElement | null>;
	clickedInside: RefObject<boolean>;
	busy: JumpSide | null;
	canGoBack: boolean;
	canGoForward: boolean;
	jump: (side: JumpSide) => void;
	preview: (side: JumpSide) => string | undefined;
	onLatest?: () => void;
}

/** Previous and next message of the user's own. Neither takes focus or uses `disabled`: a key pressed again must still land here. */
export function UserJump({ viewRef, clickedInside, busy, canGoBack, canGoForward, jump, preview, onLatest }: UserJumpProps) {
	const t = useT();
	const [hint, setHint] = useState<{ side: JumpSide; text?: string }>();
	const [waiting, setWaiting] = useState<JumpSide | null>(null);
	useEffect(() => {
		if (!busy) return setWaiting(null);
		const timer = setTimeout(() => setWaiting(busy), BUSY_MS);
		return () => clearTimeout(timer);
	}, [busy]);
	useEffect(() => {
		const onKey = (e: globalThis.KeyboardEvent) => {
			if (e.isComposing || !isKeyInChat(e, viewRef.current, clickedInside.current)) return;
			const side = (["previous", "next"] as const).find((each) => matchesShortcut(e, SIDES[each].shortcut));
			if (!side) return;
			e.preventDefault();
			e.stopPropagation();
			jump(side);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [viewRef, clickedInside, jump]);
	return (
		<div data-row-part="fixed" className={`dev3-ui flex shrink-0 items-center gap-1 whitespace-nowrap max-sm:pe-[4px] [@media(pointer:coarse)]:pe-[4px] ${COMPOSER_ROW_GAP}`} data-testid="harness-own-messages">
			<div role="group" aria-label={t("harness.ownMessages")} className={`flex items-center gap-1 ${COMPOSER_ROW_GAP}`}>
				<span aria-hidden="true" className="me-1 text-xs font-medium text-role-user">
					<span className="[@container(max-width:22rem)]:hidden">{t("harness.ownMessages")}</span>
					<span className="hidden [@container(max-width:22rem)]:inline">{t("harness.ownMessagesShort")}</span>
				</span>
				{(["previous", "next"] as const).map((side) => {
					const { shortcut, icon, label } = SIDES[side];
					const off = side === "previous" ? !canGoBack : !canGoForward;
					const describe = () => setHint({ side, text: off ? undefined : preview(side) });
					const detail = !off && hint?.side === side && hint.text;
					return (
						<Tooltip key={side} content={t(label)} detail={detail && <div dir="auto" className="truncate">{detail}</div>} kbd={paletteShortcutKeys(shortcut, isMac(), isRemote()) || undefined} placement="top">
							<button
								type="button"
								aria-label={t(label)}
								aria-disabled={off || waiting === side}
								aria-busy={waiting === side}
								onMouseEnter={describe}
								onFocus={describe}
								onMouseDown={(e) => e.preventDefault()}
								onClick={() => jump(side)}
								className={`grid size-6 shrink-0 place-items-center !p-0 ${ROUND_HIT_TARGET} ${off ? "cursor-default opacity-40" : ""}`}
								data-testid={`harness-own-${side}`}
							>
								<HarnessIcon name={icon} className={`size-4 ${HIT_ICON} ${waiting === side ? "motion-safe:animate-pulse opacity-50" : ""}`} />
							</button>
						</Tooltip>
					);
				})}
			</div>
			<Tooltip content={t("harness.jumpToLatest")} placement="top" disabled={!onLatest}>
				<button
					type="button"
					aria-label={t("harness.jumpToLatest")}
					onMouseDown={(e) => e.preventDefault()}
					onClick={onLatest}
					className={`ms-1 flex h-6 items-center justify-center gap-1 rounded-full !px-2 !py-0 text-xs !text-accent [@container(max-width:48rem)]:w-6 [@container(max-width:48rem)]:!px-0 ${ROUND_HIT_TARGET} ${onLatest ? "" : "invisible"}`}
					data-testid={onLatest ? "harness-jump-latest" : undefined}
				>
					<HarnessIcon name="arrow-down-to-line" className={`size-4 shrink-0 ${HIT_ICON}`} />
					<span className="[@container(max-width:48rem)]:hidden max-sm:hidden [@media(pointer:coarse)]:hidden">{t("harness.latest")}</span>
				</button>
			</Tooltip>
		</div>
	);
}
