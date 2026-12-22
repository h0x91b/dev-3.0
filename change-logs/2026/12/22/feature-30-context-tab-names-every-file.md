Short: Context tab names every instruction file

The dev3 Agent Context tab now lists each instruction file it loaded by name, grouped as yours, from folders above the task folder, or this project's, with its size, instead of one "global instructions" row. Files the loader left out on purpose (someone else's code, a duplicate path, a link outside the task folder, a file holding only dev3's terminal block) show as skipped with the reason, and clicking a file row shows that file as it is on disk now; a skipped link never opens and names where it leads instead.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2851)
