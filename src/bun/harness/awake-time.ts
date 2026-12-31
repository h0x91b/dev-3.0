/** Sample at least this often while a deadline is live. A long gap means the host itself could not run. */
export const SAMPLE_MS = 5_000;

export class AwakeTime {
	private last = performance.now();
	private elapsed = 0;

	constructor(private readonly interval = SAMPLE_MS) {}

	read(): number {
		const now = performance.now();
		const gap = now - this.last;
		this.last = now;
		if (gap <= Math.max(20_000, this.interval * 2)) this.elapsed += gap;
		return this.elapsed;
	}
}
