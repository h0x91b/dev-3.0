import type { ExtensionFactory } from "./turn";

/** pi keeps a tool a session once dropped inactive (a run without it removed it), even when registered again. */
export function keepActive(pi: Parameters<ExtensionFactory>[0], ...names: string[]): void {
	const active = pi.getActiveTools();
	const missing = names.filter((name) => !active.includes(name));
	if (missing.length) pi.setActiveTools([...active, ...missing]);
}
