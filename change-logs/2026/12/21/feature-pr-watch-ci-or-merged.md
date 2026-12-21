Short: Watch CI and merge at once

`dev3 pr watch --until ci,merged` (either order) sends one message on the first of: CI finished, or the PR merged or closed. Each PR watch message now says which command to run next.
