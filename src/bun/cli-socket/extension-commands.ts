import { getExtensionStatus } from "../extension-runs";
import type { Handler } from "./shared";

/** Read-only on purpose: installing and trusting an extension is the user's own act in Settings. */
export const extensionHandlers: Record<string, Handler> = {
	"extension.status": async () => getExtensionStatus(),
};
