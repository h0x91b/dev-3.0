import { type ComponentPropsWithoutRef, type ReactNode, useId } from "react";
import { hasTextRefs, TaskRefText } from "../components/TaskRefText";
import { plainRefs } from "../../shared/task-refs";

/** Text lying over its control: a press on the words falls through to it, a press on a reference opens the reference. */
export const OVER_CONTROL = "pointer-events-none relative [&_:is(button,a)]:pointer-events-auto";

/** What a stretched control is called: all the words lying over it. */
const optionName = (text: string, detail?: string, note?: string) => [plainRefs(text), detail && plainRefs(detail), note].filter(Boolean).join(" ");

interface OptionLabelProps {
	text: string;
	/** Said after the text, in the option and in its name. */
	note?: string;
	/** The note's size and colour. */
	noteClassName?: string;
	/** A second line under the text: what picking it leads to. */
	detail?: string;
	className: string;
	input: ComponentPropsWithoutRef<"input"> & { "data-testid"?: string };
}

/**
 * A radio or checkbox with its text. A reference may not sit inside the label (a control in a control), so with one the
 * label is stretched under the text and the chip is its neighbour: its own Tab stop, which never picks the option.
 */
export function OptionLabel({ text, note, noteClassName = "text-xs text-fg-3", detail, className, input }: OptionLabelProps) {
	const id = useId();
	const refs = hasTextRefs(text) || (!!detail && hasTextRefs(detail));
	const words = (
		<>
			<span className={`min-w-0 break-words ${detail ? "flex-1" : ""} ${refs ? OVER_CONTROL : ""}`}>
				<TaskRefText text={text} pathLinks={false} />
				{detail && <span className="block text-fg-2"><TaskRefText text={detail} pathLinks={false} /></span>}
			</span>
			{note && <span className={`shrink-0 ${noteClassName} ${refs ? OVER_CONTROL : ""}`}>{note}</span>}
		</>
	);
	if (!refs) {
		return (
			<label className={className}>
				<input {...input} />
				{words}
			</label>
		);
	}
	return (
		<div className={`relative ${className}`}>
			<label htmlFor={id} className="absolute inset-0 cursor-pointer" />
			<input {...input} id={id} aria-label={optionName(text, detail, note)} className={`relative ${input.className ?? ""}`} />
			{words}
		</div>
	);
}

interface OptionButtonProps extends Omit<ComponentPropsWithoutRef<"button">, "children"> {
	text: string;
	/** What `children` draws besides the text: a reference there counts, and it is part of the name. */
	detail?: string;
	note?: string;
	/** The box the content is laid out in, with the button's own padding. */
	contentClass: string;
	/** What stands around the text; nothing when absent. */
	children?: (words: ReactNode) => ReactNode;
	"data-testid"?: string;
}

/** A kit button with its text, the same way: with a reference in it the button is stretched under the text. */
export function OptionButton({ text, detail, note, contentClass, children = (words) => <span className="min-w-0 break-words">{words}</span>, className = "", ...button }: OptionButtonProps) {
	const content = children(<TaskRefText text={text} pathLinks={false} />);
	if (!hasTextRefs(text) && !(detail && hasTextRefs(detail))) return <button type="button" {...button} className={`${contentClass} ${className}`}>{content}</button>;
	return (
		// The lift moves the whole option: the button's own would slide it out from under its text.
		<span className="relative inline-flex max-w-full transition-transform duration-150 hover:-translate-y-px has-[:disabled]:transform-none">
			<button type="button" aria-label={optionName(text, detail, note)} {...button} className={`peer !absolute inset-0 !m-0 !transform-none ${className}`} />
			<span className={`${OVER_CONTROL} ${contentClass} border border-transparent text-fg peer-disabled:opacity-[.42]`}>{content}</span>
		</span>
	);
}
