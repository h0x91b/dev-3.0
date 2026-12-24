import type { ReactNode } from "react";
import { HarnessIcon } from "../../harness/HarnessIcon";
import "../raised-action.css";
import "./sign-in-actions.css";

/**
 * One way to sign in, as an action: a surface raised off the dialog, a leading mark and a trailing
 * arrow, so it never reads as the inset fields beside it. Render inside a `.dev3-ui` subtree.
 */
export default function SignInChoiceButton({
	icon,
	label,
	detail,
	disabled,
	autoFocus,
	onClick,
	testId,
}: {
	icon: ReactNode;
	label: string;
	detail?: string | null;
	disabled?: boolean;
	autoFocus?: boolean;
	onClick: () => void;
	testId?: string;
}) {
	return (
		<button type="button" disabled={disabled} autoFocus={autoFocus} onClick={onClick} data-testid={testId} className="raised-action sign-in-choice">
			<span className="sign-in-choice-mark" aria-hidden="true">
				{icon}
			</span>
			<span className="min-w-0 flex-1">
				<span className="block text-fg text-sm font-medium break-words">{label}</span>
				{detail ? <span className="block text-fg-2 text-xs mt-0.5 text-pretty break-words">{detail}</span> : null}
			</span>
			<HarnessIcon name="arrow-right" className="sign-in-choice-arrow" />
		</button>
	);
}
