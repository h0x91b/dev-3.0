Short: Watch CI and merge at once

`dev3 pr watch --until ci,merged` (either order) sends one message on the first of: CI finished, or the PR merged or closed. Each PR watch message now says which command to run next. Watches from different identified agent panes on one PR no longer replace each other.

Contributed by @diverru (h0x91b/dev-3.0#2767)
