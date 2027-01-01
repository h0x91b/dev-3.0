Short: Allow slower dev server restarts

The CLI now allows at least 120 seconds for dev-server start and restart requests instead of cutting them off after 30 seconds. A longer --timeout extends the request limit too, and --wait still gets its full time to check for a listening port.
