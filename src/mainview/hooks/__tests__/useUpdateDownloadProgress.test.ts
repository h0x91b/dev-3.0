import { describe, it, expect, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useUpdateDownloadProgress, resetUpdateDownloadProgressForTests } from "../useUpdateDownloadProgress";

function emit(name: string, detail: unknown) {
	act(() => { window.dispatchEvent(new CustomEvent(name, { detail })); });
}

describe("useUpdateDownloadProgress", () => {
	beforeEach(resetUpdateDownloadProgressForTests);

	it("reports the percent while downloading", () => {
		const { result } = renderHook(() => useUpdateDownloadProgress());

		emit("rpc:updateDownloadProgress", { status: "downloading", progress: 42 });

		expect(result.current).toEqual({ status: "downloading", progress: 42 });
	});

	it.each(["complete", "idle"])("clears on %s", (status) => {
		const { result } = renderHook(() => useUpdateDownloadProgress());
		emit("rpc:updateDownloadProgress", { status: "downloading", progress: 42 });

		emit("rpc:updateDownloadProgress", { status });

		expect(result.current).toEqual({ status: null, progress: null });
	});

	it("clears when an update becomes available", () => {
		const { result } = renderHook(() => useUpdateDownloadProgress());
		emit("rpc:updateDownloadProgress", { status: "downloading", progress: 42 });

		emit("rpc:updateAvailable", { version: "1.2.3" });

		expect(result.current).toEqual({ status: null, progress: null });
	});

	it("keeps the progress across an unmount and remount", () => {
		const first = renderHook(() => useUpdateDownloadProgress());
		emit("rpc:updateDownloadProgress", { status: "downloading", progress: 42 });
		first.unmount();

		const second = renderHook(() => useUpdateDownloadProgress());

		expect(second.result.current).toEqual({ status: "downloading", progress: 42 });
	});
});
