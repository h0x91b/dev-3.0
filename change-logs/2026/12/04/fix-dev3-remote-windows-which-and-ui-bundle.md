Short: dev3 remote starts on Windows

`dev3 remote` now starts on Windows: it looks `cloudflared` up without the Unix `which`, finds the desktop app's UI through a `dev3-bundle.json` the app writes next to the CLI it installs in `~/.dev3.0/bin`, prints `dev3 remote logs` without `tail`, and suggests `winget install Cloudflare.cloudflared` instead of a Homebrew command.

Suggested by @gabor-rgb (h0x91b/dev-3.0#2499)
