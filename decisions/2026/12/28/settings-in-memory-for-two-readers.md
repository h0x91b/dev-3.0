# Only two readers get the settings from memory

## Context
On a busy disk one `existsSync` or `readFileSync` of the settings held the main thread for up to 2.5 s. The background polls and every answer of a dev3 Agent chat read them.

## Decision
- `loadSettings()` reads every file off the thread, so its callers block nothing and still get the disk's current state.
- `settingsInMemory()` serves two synchronous paths that run all the time: the sleep guard and the usage tracking of a chat. A one-second check of the files' inode, size and time, off the thread, notices a save by another dev3. A save in this process is seen at once, and an unreadable file keeps the last good settings.
- The polls read the native terminal records with async calls, with no cache.

## Risks
A value from memory can be a second old. So it must never be the base of a save (it would undo the other dev3's change) and never answer a telemetry or approval question.

## Alternatives considered
- Memory behind `loadSettings()` for everyone: most of its callers change a field and save the whole object.
- `fs.watch` on `~/.dev3.0`: that folder changes all the time, and a missed event would leave a stale value for good.
