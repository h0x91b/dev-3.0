import { configure, getConfig } from "@testing-library/react";
import userEvent from "@testing-library/user-event/dist/esm/index.js";
import { settle, turns } from "./test-wait-for";

export { PointerEventsCheckLevel } from "@testing-library/user-event/dist/esm/index.js";
export { userEvent, userEvent as default };

/**
 * `@testing-library/user-event` in renderer tests (aliased in `vitest.config.ts`). The package sleeps
 * in a `setTimeout(0)` after every key press and pointer move, a quarter of those tests' time. A test
 * that needs the pause passes its own `delay`.
 */

/** Where each direct call takes its options; `clear` and `tab` take none. */
const OPTIONS_AT = {
	click: 1, copy: 0, cut: 0, dblClick: 1, deselectOptions: 2, hover: 1, keyboard: 1, paste: 1,
	pointer: 1, selectOptions: 2, setup: 0, tripleClick: 1, type: 2, unhover: 1, upload: 2,
} as const;

const api = userEvent as unknown as Record<string, (...args: unknown[]) => unknown>;
for (const [name, at] of Object.entries(OPTIONS_AT)) {
	const original = api[name];
	api[name] = (...args) => {
		while (args.length < at) args.push(undefined);
		args[at] = { delay: null, ...(args[at] as object | undefined) };
		return original(...args);
	};
}

/** React runs passive effects in a later turn, and the sleeps used to cover that. */
const TURNS_FOR_EFFECTS = 5;
const { asyncWrapper } = getConfig();
configure({
	asyncWrapper: (callback) => asyncWrapper(async () => {
		const result = await callback();
		await settle(() => turns(TURNS_FOR_EFFECTS));
		return result;
	}),
});
