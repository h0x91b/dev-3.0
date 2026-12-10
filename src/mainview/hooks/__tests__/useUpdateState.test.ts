import { describe, it, expect } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useUpdateAnnouncements, useUpdateDownloadProgress } from "../useUpdateState";

function emit(name: string, detail: unknown) {
	act(() => { window.dispatchEvent(new CustomEvent(name, { detail })); });
}

describe("useUpdateAnnouncements", () => {
	it("bumps the announcement on a plain event", () => {
		const { result } = renderHook(() => useUpdateAnnouncements());

		emit("rpc:updateAvailable", { version: "1.2.3" });

		expect(result.current.updateVersion).toBe("1.2.3");
		expect(result.current.updateAnnouncement).toBe(1);
	});

	it("updates the version but not the announcement on a silent event", () => {
		const { result } = renderHook(() => useUpdateAnnouncements());
		emit("rpc:updateAvailable", { version: "1.2.3" });

		emit("rpc:updateAvailable", { version: "1.2.4", silent: true });

		expect(result.current.updateVersion).toBe("1.2.4");
		expect(result.current.updateAnnouncement).toBe(1);
	});
});

describe("useUpdateDownloadProgress", () => {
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
});
