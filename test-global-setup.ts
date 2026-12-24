import { cleanupTestIsolation } from "./test-isolation";

export default function setupTestSandbox(): () => void {
	const root = process.env.DEV3_TEST_ROOT;
	if (!root) throw new Error("DEV3_TEST_ROOT was not configured by the Vitest config");
	const socketRoot = process.env.DEV3_TEST_SOCKET_ROOT;
	// Vitest runs a teardown before it closes its workers, and those may still write here: wait for the exit.
	return () => void process.once("exit", () => cleanupTestIsolation(root, socketRoot));
}
