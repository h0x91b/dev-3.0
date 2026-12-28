/**
 * The process on the other end of `tmux pipe-pane` (`dev3 __dev-server-log <path>`).
 *
 * tmux hands a pane's raw output to a shell command's stdin; this reads that and
 * writes the same bytes as plain text. Doing it in our own process rather than
 * `cat >> file` is what gives the log stripped escapes, collapsed progress bars
 * and a size cap — and what keeps the pane untouched: the dev server still owns a
 * real tty, so its colours and interactive keys work exactly as before.
 *
 * A dev3 task's run names a second file: a small copy that keeps the colours, for the Output tab. The first stays
 * plain, because agents and `dev3 dev-server logs` read it.
 *
 * It must survive the app: the capture keeps running while dev3 is closed, and
 * needs no socket for the same reason a pane run does not.
 */

import { DevServerLogWriter } from "../../bun/dev-server-log";
import { DEV_SERVER_COLOUR_LOG_KEEP_BYTES, DEV_SERVER_COLOUR_LOG_MAX_BYTES } from "../../shared/dev-server-log";
import { exitUsage } from "../output";

export async function handleDevServerLogSink(argv: string[]): Promise<void> {
	const [path, colourPath] = argv;
	if (!path) exitUsage("usage: dev3 __dev-server-log <log-file> [coloured-copy]");

	const writers = [new DevServerLogWriter(path)];
	if (colourPath) writers.push(new DevServerLogWriter(colourPath, { keepStyles: true, maxBytes: DEV_SERVER_COLOUR_LOG_MAX_BYTES, keepBytes: DEV_SERVER_COLOUR_LOG_KEEP_BYTES }));
	const close = () => writers.forEach((writer) => writer.close());
	const stop = () => {
		close();
		process.exit(0);
	};
	// tmux closes the pipe by killing this process; flush the held line first so a
	// dev server's last output is not the one line missing from its log.
	process.on("SIGTERM", stop);
	process.on("SIGHUP", stop);

	for await (const chunk of Bun.stdin.stream()) for (const writer of writers) writer.write(chunk);
	close();
}
