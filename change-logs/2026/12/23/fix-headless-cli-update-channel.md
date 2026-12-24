Short: CLI updates recognize their channel

`dev3 update` and headless self-update now recognize which channel the installed CLI was built for, so a stable install updates from the stable feed instead of refusing it as another channel's build. Crossing between stable and canary is still refused, and the refusal now names both channels.

Suggested by @ittaiz (bug report)
