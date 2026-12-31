import "./SendInField.css";
import type { RefObject } from "react";
import { isTouchPrimary } from "../utils/platform";
import { HarnessIcon } from "./HarnessIcon";

/** Placed over a field's bottom end corner; the field needs `send-in-field-input pe-[max(3rem,48px)]` and a relative parent. */
export function SendInField({ label, blocked, busy, onSend, fieldRef, testId, className }: { label: string; blocked: boolean; busy: boolean; onSend: () => void; fieldRef: RefObject<HTMLTextAreaElement | null>; testId: string; className?: string }) {
	return (
		<button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => {
			if (!isTouchPrimary()) fieldRef.current?.focus({ preventScroll: true });
			onSend();
		}} aria-disabled={blocked} aria-busy={busy} aria-label={label} title={label} className={`absolute bottom-1 end-1 grid size-8 place-items-center rounded-full bg-accent-fill text-white hover:bg-accent-fill-hover aria-disabled:cursor-default aria-disabled:opacity-45 after:absolute after:-inset-y-1 after:-start-1 after:end-0 after:content-[''] [@media(pointer:coarse)]:after:bottom-auto [@media(pointer:coarse)]:after:top-1/2 [@media(pointer:coarse)]:after:-translate-y-1/2 [@media(pointer:coarse)]:after:start-auto [@media(pointer:coarse)]:after:size-[44px] transition-[background-color,color,scale] duration-150 motion-safe:active:scale-[0.96]${className ? ` ${className}` : ""}`} data-testid={testId}>
			<HarnessIcon name="send-horizontal" className="size-4" />
		</button>
	);
}
