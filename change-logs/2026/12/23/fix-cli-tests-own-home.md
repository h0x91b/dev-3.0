Every CLI test file now runs with its own home folder, so test files running in parallel no longer overwrite or delete each other's `projects.json` and fail at random.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2929)
