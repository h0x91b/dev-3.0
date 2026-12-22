/** Every Expand button on screen → its fence, so focus finds the same chart after its live row became the stored one. */
const fences = new WeakMap<Element, string>();

export function expandTriggerRef(code: string): (button: HTMLButtonElement | null) => void {
	return (button) => {
		if (button) fences.set(button, code);
	};
}

export function findExpandTrigger(root: ParentNode, code: string): HTMLElement | null {
	return [...root.querySelectorAll<HTMLElement>(".dev3-chart-expand")].find((button) => fences.get(button) === code) ?? null;
}
