Short: The browser UI loads faster

The browser UI (`dev3 remote`) sends its scripts compressed, about 3 MB instead of 10 MB, and the browser keeps them until the next dev3 update. The first load is several times faster on a slow link, and later loads download almost nothing.
