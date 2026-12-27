Short: CLI switches keep your text

Command-line switches such as `--json`, `--force` and `--dry-run` no longer swallow the word after them, so `dev3 message --json "text"` sends the text and `--json -` reads it from stdin.
