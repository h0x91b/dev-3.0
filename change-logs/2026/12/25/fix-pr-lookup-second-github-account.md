Short: PR lookups with two GitHub accounts

With two accounts signed in to gh, `dev3 pr watch`, `dev3 task create --pr` and the PR badge now find pull requests in a repository only one of them can see: dev3 reads as an account that has access, starting with the one your command used, and an account set in Project Settings always wins. When no account has access, the message names the accounts instead of claiming there is no pull request, and `dev3 pr create` names the account that was refused. dev3 also stops asking GitHub about such a repository on every poll.
