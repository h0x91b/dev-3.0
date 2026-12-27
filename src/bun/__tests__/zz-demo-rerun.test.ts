import { expect, it } from "vitest";
it("demo: passes in attempt 3 only", () => expect(process.env.GITHUB_RUN_ATTEMPT).toBe("3"));
