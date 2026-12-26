import { createLogger } from "./logger";
import { traceRequest } from "./stall-breadcrumbs";

const log = createLogger("handlers");

/**
 * A handler's error goes to its caller only. A TypeError is a defect of ours, such as changing a loaded task in place
 * (its nested values are frozen, see board-file-cache.ts), so it also needs a line saying which action failed and where.
 */
export function logCodeError(action: string, error: unknown): void {
	if ((error as Error | null)?.name !== "TypeError") return;
	const { message, stack } = error as Error;
	log.error("Action failed on a code error", { action, error: message, stack });
}

type Handlers = Record<string, (...args: never[]) => unknown>;

/** The same handlers; one that fails on a code error logs it before the error reaches the caller. */
export function withCodeErrorLog<T extends Handlers>(handlers: T): T {
	const wrapped = Object.entries(handlers).map(([name, handler]) => {
		const fail = (error: unknown): never => {
			logCodeError(name, error);
			throw error;
		};
		return [name, (...args: never[]) => {
			try {
				const result = traceRequest(`rpc ${name}`, () => handler(...args));
				return result instanceof Promise ? result.catch(fail) : result;
			} catch (error) {
				return fail(error);
			}
		}];
	});
	return Object.fromEntries(wrapped) as T;
}
