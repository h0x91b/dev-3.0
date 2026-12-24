/** `loopback-probe.ts` in a worker, guarded as `loopback-worker.ts` guards the real one. */
import "./loopback-only";
await import("./loopback-probe");
