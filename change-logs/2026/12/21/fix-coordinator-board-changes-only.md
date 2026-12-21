Short: Coordinators get board changes only

A coordinator now gets the whole `<dev3-board>` only on the first message (and after its context may have lost it, or hourly); later messages carry just the rows that changed, and no board at all when nothing changed, instead of a full ~12k-character board on every report. In a dev3 conversation a board past the 8,000-character live limit no longer shows as raw XML, and a changes-only board is labelled "Board changes" with its count, collapsed to one line.
