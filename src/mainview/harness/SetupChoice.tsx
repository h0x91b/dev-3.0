import type { ButtonHTMLAttributes } from "react";
import { ROLE_BUTTON } from "./role-buttons";
import { TOUCH_TARGET } from "./touch-target";

export const SETUP_CONTROL = `min-h-9 text-sm ${TOUCH_TARGET}`;

/** A choice and, under it, what it does. */
export function SetupChoice({ label, effect, primary, ...button }: { label: string; effect: string; primary?: boolean } & Pick<ButtonHTMLAttributes<HTMLButtonElement>, "disabled" | "onClick" | "aria-describedby"> & { "data-testid": string }) {
	return (
		<button type="button" {...button} className={primary ? `primary ${SETUP_CONTROL}` : ROLE_BUTTON}>
			<span className="flex w-full min-w-0 flex-col text-left">
				<span className="font-semibold">{label}</span>
				<span className={`text-xs font-normal text-pretty ${primary ? "" : "text-fg-2"}`}>{effect}</span>
			</span>
		</button>
	);
}
