Short: Sign out of a refused dev3 account

Signing out of a dev3 harness account now works even when its `auth.json` holds a key dev3 refuses to resolve (a `"!command"` value): dev3 removes that provider's entry itself instead of telling you to delete the file by hand, and says so if the account is still refused for another reason.
