/**
 * One number the host changes while a turn runs, read by the turn's thread without asking (`HarnessTurnRequest.ended`,
 * `approvals`). Threads share its memory; a harness in a process of its own hears each change (`process-link.ts`), so
 * every write goes through here.
 */
type Listener = (value: number) => void;

const listeners = new WeakMap<Int32Array, Set<Listener>>();

export const newFlag = (value = 0): Int32Array => {
	const flag = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
	Atomics.store(flag, 0, value);
	return flag;
};

export function setFlag(flag: Int32Array, value: number): void {
	if (Atomics.exchange(flag, 0, value) !== value) for (const listener of listeners.get(flag) ?? []) listener(value);
}

/** Each change from now on; the returned function ends it. */
export function onFlag(flag: Int32Array, listener: Listener): () => void {
	const all = listeners.get(flag) ?? new Set();
	listeners.set(flag, all.add(listener));
	return () => void all.delete(listener);
}
