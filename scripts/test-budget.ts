#!/usr/bin/env bun
/** Prints how many vitest workers `bun run test` may use in total right now. See `test-workers.ts`. */
import { availableParallelism } from "node:os";
import { concurrentBudget, measureIdleCores } from "../test-workers";

console.log(concurrentBudget(availableParallelism(), await measureIdleCores()));
