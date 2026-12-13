Short: Auto no longer reports no free account

Auto account routing no longer refuses every Claude login when their last reading carried only the weekly window: Claude often omits `five_hour`, and the lone `seven_day` window was taken for the short one and pushed to "hot" by the stale-reading drift. A weekly-only reading now counts its short window as rolled over, keeps the weekly floor, and Auto picks a login with room instead of saying "no account free".
