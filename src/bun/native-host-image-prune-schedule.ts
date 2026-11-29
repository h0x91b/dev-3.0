import { createLogger } from "./logger";

const log = createLogger("native-host-image-prune-schedule");

export const STARTUP_HOST_IMAGE_PRUNE_DELAY_MS = 5_000;

/** Delayed and lazily imported so reading session records and deleting images never holds up boot. */
export function scheduleStartupHostImagePrune(): void {
	const timer = setTimeout(() => {
		import("./native-host-runtime")
			.then(({ pruneStagedHostImages }) => pruneStagedHostImages())
			.catch((err) => log.warn("Native host image prune could not be scheduled", { error: String(err) }));
	}, STARTUP_HOST_IMAGE_PRUNE_DELAY_MS);
	timer.unref?.();
}
