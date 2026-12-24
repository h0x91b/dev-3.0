# Raise Bun's HTTP request limit at launch

## Context

Bun opens at most 256 HTTP requests at once per process, and every worker shares that number. dev3 Agent chats hold one streaming request each, so from about 230 live chats model calls stopped at 62-65 a second while the CPU was idle.

## Investigation

All on Bun 1.4.5, the packaged runtime (macOS arm64; Linux arm64 in a container).

- `BUN_CONFIG_MAX_HTTP_REQUESTS` (1 to 65535) is read once, before our code. Setting it in code, even before the first request, does nothing. An invalid value is ignored with an error line.
- Bun loads `.env` from its working directory before it reads the variable, so a `.env` works. Electrobun's launcher starts Bun with the executable's own folder as cwd on all three systems and passes its environment through.
- macOS: `codesign` refuses a plain file in `Contents/MacOS` ("code object is not signed at all"). A symlink there into `Resources` signs and verifies, but Electrobun's self-extractor (every first install from the DMG) reads the link target from the entry body, where tar does not put it, and drops the link. The signature would then name a missing file.
- `process.execve` exists in Bun and keeps the pid and argv0. The restart costs about 20-30 ms.
- One open streaming request costs 50-70 KB of memory (TLS at the upper end) and one file descriptor. Bun raises its own soft descriptor limit to the hard one, so the 256 a macOS app starts with is not a limit.

## Decision

`HTTP_REQUEST_LIMIT` in `src/shared/http-request-limit.ts`, carried by:

- **Linux and Windows desktop:** `bin/.env`, written by `scripts/raise-http-request-limit.ts` in `postBuild`.
- **macOS desktop:** the same script puts a few lines at the head of `Resources/main.js` that restart the process once with `process.execve`. Signing seals the file afterwards.
- **`dev3 remote`:** the detached child and the server started by an update get the variable from their parent. A foreground start (systemd, Docker, `--no-detach`) restarts itself with `process.execve`, so its supervisor sees the same pid (`src/cli/http-request-limit.ts`).

Both entry points call `takeHttpRequestLimit(process.env)` first: it logs the limit and deletes the variable, so agents and their own Bun programs do not inherit it. A `Bun.spawn` without `env` would still pass it on, which `src/bun/spawn.ts` already rules out.

The limit is never a reason not to start. A failed `process.execve` throws (checked on 1.4.5 with a missing file, a refused one and an environment that is too large) and the start goes on with 256; an invalid or missing variable means 256 too. The restart marks its pid in `DEV3_HTTP_LIMIT_RESTARTED`; the pid survives `execve`, so one process restarts at most once, even if a later Bun dropped its variable.

The build proves it: the packaged launcher starts the packaged Bun with a probe as its app, and the build fails unless exactly the limit is open at once. The Windows launch proof also checks the value the real app reports in its ready marker.

## Number

500 chats had at most 392 requests open at once with a limit of 1,024, and exactly 256 with the default. 2,048 leaves room for 1,000 chats, their subagents and long-lived MCP streams; it costs nothing until it is used. Runs at 1,000 chats may refine it.

## Risks

- `dev3 remote --no-detach` on Windows keeps 256: `process.execve` does not exist there. The default, detached start is raised.
- An Electrobun upgrade may change the head of `main.js` or the launcher's cwd. Both fail the build.
- A variable set to another number in the user's own environment wins over `bin/.env` on Linux and Windows. The log line shows it.

## Alternatives considered

- `LSEnvironment` in Info.plist: only for launches through LaunchServices, which caches it, and it does nothing on the other systems.
- A wrapper script or a patched launcher in place of Electrobun's: another signed executable to build for every system.
- A helper process for requests, or `node:http` in the worker: every provider call would go through new code, for a limit that one variable lifts.
