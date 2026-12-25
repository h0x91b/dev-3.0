import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrafficRecord } from "../components/agent-traffic/traffic-model";
import { messageEvents } from "../components/agent-traffic/traffic-timeline";
import { useTrafficPlayback } from "../components/agent-traffic/useTrafficPlayback";


function record(key: string, second: number): TrafficRecord {
	return {
		key,
		row: {
			v: 1,
			at: new Date(Date.UTC(2026, 8, 7, 10, 0, second)).toISOString(),
			fromTaskId: "sender",
			fromSeq: 1,
			toTaskId: "receiver",
			toSeq: 2,
			toProjectId: "project",
			kind: "immediate",
			body: key,
			bodyKind: "text",
			status: "delivered",
		},
	};
}

const first = record("first", 1);
const second = record("second", 2);
const third = record("third", 3);
const records = [third, second, first];
const defaultInterval = 1629;
// The hook walks a timeline union now, so the fixtures are wrapped once here.
// `currentRecord` unwraps back to the very same record object, which is what the
// identity assertions below rely on.
const baseEvents = messageEvents(records);

function setup(initial = { events: baseEvents, enabled: true, scopeKey: "project" }) {
	return renderHook(
		(props) => useTrafficPlayback(props.events, props.enabled, props.scopeKey),
		{ initialProps: initial },
	);
}

describe("traffic playback", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("activates immediately, advances at the selected pace, and stays at the end", () => {
		const { result } = setup();
		act(() => result.current.playPause());
		expect(result.current.currentRecord).toBe(first);
		expect(result.current.revision).toBe(1);
		act(() => vi.advanceTimersByTime(defaultInterval - 1));
		expect(result.current.currentRecord).toBe(first);
		act(() => vi.advanceTimersByTime(1));
		expect(result.current.currentRecord).toBe(second);
		act(() => vi.advanceTimersByTime(defaultInterval));
		expect(result.current.currentRecord).toBe(third);
		expect(result.current.revision).toBe(3);
		expect(result.current.playing).toBe(true);
		act(() => vi.advanceTimersByTime(defaultInterval - 1));
		expect(result.current.playing).toBe(true);
		act(() => vi.advanceTimersByTime(1));
		expect(result.current.playing).toBe(false);
		expect(result.current.ended).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
		act(() => vi.advanceTimersByTime(22000));
		expect(result.current.index).toBe(2);
	});

	it("steps, seeks and clamps while pausing; repeated activation triggers a new revision", () => {
		const { result } = setup();
		act(() => result.current.step(-1));
		expect(result.current.currentRecord).toBe(second);
		act(() => result.current.step(-1));
		expect(result.current.currentRecord).toBe(first);
		act(() => result.current.step(1));
		expect(result.current.currentRecord).toBe(second);
		act(() => result.current.seek(100));
		expect(result.current.currentRecord).toBe(third);
		act(() => result.current.seek(-100));
		expect(result.current.currentRecord).toBe(first);
		const revision = result.current.revision;
		act(() => result.current.seek(0));
		expect(result.current.revision).toBe(revision + 1);
		act(() => result.current.restart());
		expect(result.current.revision).toBe(revision + 2);
		expect(result.current.playing).toBe(true);
		act(() => result.current.step(1));
		expect(result.current.currentRecord).toBe(second);
		expect(result.current.playing).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("releases timers and replay state when disabled, changing scope, or unmounting", () => {
		const { result, rerender, unmount } = setup();
		act(() => result.current.playPause());
		rerender({ events: baseEvents, enabled: false, scopeKey: "project" });
		expect(result.current.index).toBe(-1);
		expect(vi.getTimerCount()).toBe(0);
		act(() => result.current.playPause());
		expect(result.current.playing).toBe(false);
		rerender({ events: baseEvents, enabled: true, scopeKey: "project" });
		expect(result.current.index).toBe(-1);
		act(() => result.current.playPause());
		rerender({ events: messageEvents([third]), enabled: true, scopeKey: "another-project" });
		expect(result.current.events.flatMap((event) => (event.kind === "message" ? [event.record] : []))).toEqual([third]);
		expect(result.current.index).toBe(-1);
		expect(vi.getTimerCount()).toBe(0);
		rerender({ events: baseEvents, enabled: true, scopeKey: "another-project" });
		act(() => result.current.playPause());
		expect(vi.getTimerCount()).toBe(1);
		unmount();
		expect(vi.getTimerCount()).toBe(0);
	});

	describe("seekToTime — the entry range", () => {
		const atSecond = (second: number) => Date.UTC(2026, 8, 7, 10, 0, second);

		it("lands on the first event at or after the time and reports that it did", () => {
			const { result } = setup();
			let landed = false;
			act(() => { landed = result.current.seekToTime(atSecond(2)); });
			expect(landed).toBe(true);
			expect(result.current.currentRecord).toBe(second);
			expect(result.current.cursor.at).toBe(atSecond(2));
			// Between two events it moves forward, never back onto the earlier one.
			act(() => { result.current.seekToTime(atSecond(1) + 500); });
			expect(result.current.currentRecord).toBe(second);
		});
	});
});
