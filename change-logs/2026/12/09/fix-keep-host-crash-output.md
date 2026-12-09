Short: Keep host crash output in logs

The desktop host now keeps its stderr in a per-launch file under the logs folder and reports the previous run's crash (macOS crash report and Bun panic output) at the next startup. dev3's worker threads are named, so crash reports show which thread failed.
