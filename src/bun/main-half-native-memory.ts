import type { NativeMainHalfBaseline } from "../shared/main-half-layout";

const baselines = new Map<string, NativeMainHalfBaseline>();

export function nativeMainHalfBaseline(taskId: string): NativeMainHalfBaseline | undefined {
	return baselines.get(taskId);
}

export function rememberNativeMainHalf(taskId: string, baseline: NativeMainHalfBaseline): void {
	baselines.set(taskId, baseline);
}

/** The pane set is gone: a later one starts from a clean slate. */
export function forgetNativeMainHalf(taskId: string): void {
	baselines.delete(taskId);
}
