Short: Dev server status shows crashed scripts

A dev server whose script exited with an error kept its pane open and was reported as running, so `dev3 dev-server start --wait` waited the whole timeout. Status now shows `exited (code N)` for such a server, and `--wait` fails at once with the exit code.

Contributed by @diverru (h0x91b/dev-3.0#2516)
