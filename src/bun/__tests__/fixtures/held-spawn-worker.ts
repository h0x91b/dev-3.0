// The real worker, with a start that hangs or takes the thread down when the command asks for it.
const start = Bun.spawn.bind(Bun);
Bun.spawn = ((cmd: string[], options: object) => {
	if (cmd.includes("held")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_500);
	const proc = start(cmd, options);
	if (cmd.includes("fatal")) setTimeout(() => process.exit(3), 100);
	return proc;
}) as typeof Bun.spawn;
await import("../../workers/spawn-worker");
export {};
