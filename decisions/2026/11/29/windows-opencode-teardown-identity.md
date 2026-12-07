# Context
Windows `taskkill /T` can return nonzero for a process that has already exited, while killing a PID without checking it can target an unrelated process after PID reuse. A failed stop also used to leave the in-memory owner permanently aborted.

# Investigation
The OpenCode V2 server is spawned as a detached child, and its persisted owner record already stores the PID and authenticated loopback endpoint. Windows process creation time, executable path, and command line can be read from `Win32_Process` before acting on that PID.

# Decision
`src/bun/opencode-server.ts` persists an optional Windows process identity, checks it before `taskkill`, and treats a missing/reused PID as complete only after the authenticated server endpoint stops responding. Taskkill diagnostics are sanitized before logging, and a failed Windows stop resets the in-memory controller so the owner can be retried. We do not use a Job Object: safe assignment requires creating the child suspended and assigning it through a native process handle, which the current `Bun.spawn` path does not expose.

# Risks
If PowerShell/CIM is unavailable or cannot inspect the process, teardown fails closed and retains the owner rather than risking a kill of another process. Windows execution still needs confirmation on a real Windows host; Linux/macOS termination is unchanged.

# Alternatives considered
Trusting taskkill's exit code reproduces the reported false failure, and PID-only verification is unsafe under PID reuse. A Job Object would provide stronger tree ownership but requires a separate native spawn/handle implementation beyond this targeted fix.
