Short: dev3 tasks load only dev3's extensions

A dev3 task's turn no longer picks up extensions, packages, skills or prompt templates that appear in its harness account's folder: until now, a file dropped there ran in every later turn of that account, review tasks included. Extensions now come only from the list dev3 passes, and skills only from `~/.agents/skills`, where dev3 installs its own.
