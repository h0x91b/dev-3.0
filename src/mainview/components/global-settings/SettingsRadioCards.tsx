import { useRef } from "react";
import { handleRadioGroupKeys } from "../../utils/radioGroupKeys";

/** A setting with a few named choices, each a card whose description tells it apart from the others. */
export default function SettingsRadioCards<Value extends string>({
	title,
	description,
	options,
	selected,
	testId,
	onChange,
}: {
	title: string;
	description: string;
	options: readonly { value: Value; title: string; description: string }[];
	selected: Value;
	/** Each card's test id is this and its value. */
	testId: string;
	onChange: (value: Value) => void;
}) {
	const radios = useRef<Partial<Record<Value, HTMLButtonElement | null>>>({});
	// One tab stop, and focus follows the arrows, so a screen reader announces the newly checked card.
	const select = (value: Value) => {
		onChange(value);
		radios.current[value]?.focus();
	};
	return (
		<div>
			<p className="block text-fg text-sm font-semibold mb-2">{title}</p>
			<p className="text-fg-3 text-sm mb-3">{description}</p>
			<div
				role="radiogroup"
				aria-label={title}
				className="grid gap-2 sm:grid-cols-3"
				onKeyDown={(event) => handleRadioGroupKeys(event, options.map((option) => option.value), selected, select)}
			>
				{options.map((option) => {
					const { value } = option;
					const active = selected === value;
					return (
						<button
							key={value}
							type="button"
							role="radio"
							aria-checked={active}
							tabIndex={active ? 0 : -1}
							ref={(element) => {
								radios.current[value] = element;
							}}
							data-testid={`${testId}-${value}`}
							onClick={() => onChange(value)}
							className={`flex items-start gap-3 p-3 rounded-xl border-2 transition-colors text-left ${
								active ? "border-accent shadow-lg shadow-accent/10" : "border-edge hover:border-edge-active"
							}`}
						>
							<span
								aria-hidden="true"
								className={`w-4 h-4 mt-0.5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
									active ? "border-accent" : "border-edge-active"
								}`}
							>
								{active ? <span className="w-2 h-2 rounded-full bg-accent" /> : null}
							</span>
							<span className="min-w-0">
								<span className="block text-fg text-sm font-semibold">{option.title}</span>
								<span className="block text-fg-3 text-xs mt-0.5">{option.description}</span>
							</span>
						</button>
					);
				})}
			</div>
		</div>
	);
}
