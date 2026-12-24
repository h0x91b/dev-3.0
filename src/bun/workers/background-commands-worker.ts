/** The thread every background command of dev3 Agent runs under: see `harness/command-process.ts`. */
import { parentPort } from "node:worker_threads";
import { CommandEngine } from "../harness/command-process";
import { answerCommandRequest, type CommandThreadReply, type CommandThreadRequest } from "../harness/command-thread";

const post = (reply: CommandThreadReply) => parentPort?.postMessage(reply);
const engine = new CommandEngine((id, end) => post({ type: "ended", id, end }));

// A broken pipe of one command must not end the others.
process.on("uncaughtException", () => {});
process.on("unhandledRejection", () => {});

parentPort?.on("message", (request: CommandThreadRequest) => answerCommandRequest(engine, request, post));
