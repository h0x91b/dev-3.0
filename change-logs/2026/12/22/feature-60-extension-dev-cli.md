Short: Write dev3 extensions with an agent

New `dev3 extension` commands let an agent write a dev3 extension and see it run without touching your dev3: `dev <path>` runs it on a throwaway board and a sample conversation and reports one result for every save, `status` says whether each installed extension works and why not, and `types` prints the extension API types. A board can also be opened on a chosen view from a browser address, and a view that crashes on its first draw now shows its error in Settings → Extensions, where it used to be lost.
