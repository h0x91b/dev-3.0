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
}

/** Previous and next message of the user's own. Neither takes focus or uses `disabled`: a key pressed again must still land here. */
export function UserJump({ viewRef, clickedInside, busy, canGoBack, canGoForward, jump }: UserJumpProps) {
	const t = useT();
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
		<div role="group" aria-label={t("harness.ownMessages")} className={`flex items-center gap-1 ${COMPOSER_ROW_GAP}`} data-testid="harness-own-messages">
			<HarnessIcon name="user" className="me-0.5 size-3.5 shrink-0 text-role-user" />
			{(["previous", "next"] as const).map((side) => {
				const { shortcut, icon, label } = SIDES[side];
				const off = side === "previous" ? !canGoBack : !canGoForward;
				return (
					<Tooltip key={side} content={t(label)} kbd={paletteShortcutKeys(shortcut, isMac(), isRemote()) || undefined} placement="top">
						<button
							type="button"
							aria-label={t(label)}
							aria-disabled={off || waiting === side}
							aria-busy={waiting === side}
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => jump(side)}
							className={`grid size-7 shrink-0 place-items-center !p-0 ${ROUND_HIT_TARGET} ${off ? "cursor-default opacity-40" : ""}`}
							data-testid={`harness-own-${side}`}
						>
							<HarnessIcon name={icon} className={`size-4 ${HIT_ICON} ${waiting === side ? "motion-safe:animate-pulse opacity-50" : ""}`} />
						</button>
					</Tooltip>
				);
			})}
		</div>
	);
}
