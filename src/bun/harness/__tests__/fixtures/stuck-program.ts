/** What a leaked test program looked like: it spins without a pause, SIGTERM waits for that loop, and a command it started runs beside it. */
import "./exit-with-parent";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import "proper-lockfile";

const command = spawn("sleep", ["300"], { stdio: "ignore", detached: true });
writeFileSync(process.argv[2], `${process.pid} ${command.pid}`);
for (;;) await null;
