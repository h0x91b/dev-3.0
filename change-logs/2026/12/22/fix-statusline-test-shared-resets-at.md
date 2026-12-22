The statusline fast-path test no longer fails when its two runs fall in different seconds: both runs now share one rate-limit reset time instead of each reading the clock, and the reset countdown sits mid-minute so a slow second run prints the same value.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2857)
