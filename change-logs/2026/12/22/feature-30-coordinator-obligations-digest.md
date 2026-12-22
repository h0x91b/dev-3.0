Short: Coordinators keep track of unfinished work

A coordinator now keeps seeing what is still owed after it acknowledged an event: who waits on you, which task depends on another (`dev3 task watch set --depends-on`), merged work still open and overdue checks, as a short block that appears only when something changed. With `dev3 task watch notify on`, a check it planned wakes it once when due, even if nothing else happens, and one missed while dev3 was closed or the coordinator was busy is caught up; a snooze or a wait on you keeps it quiet.
