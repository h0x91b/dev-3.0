On Canary, a busy machine freezes the window less: dev3 starts its background checks (`git`, `tmux`, `ps`, `lsof`) from separate threads. `DEV3_SPAWN_THREAD=0` turns it off.
