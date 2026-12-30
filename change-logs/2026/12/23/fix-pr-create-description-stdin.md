Short: PR descriptions read from stdin

`dev3 pr create --description -` now reads the pull request description from a pipe or heredoc, as its help promised, instead of publishing a literal dash. With nothing piped it stops with exit code 3 before pushing the branch or opening the pull request.

Suggested by @ob1 (h0x91b/dev-3.0#2959)
