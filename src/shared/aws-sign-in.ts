/** An `aws sso login` dev3 runs for a dev3 Agent chat whose AWS session ended. Decision: `decisions/2026/12/26/aws-sign-in-from-a-chat.md`. */
export interface AwsSignInTarget {
	projectId: string;
	taskId: string;
	/** The failed chat run, or the child run when `subagent` is true. */
	runId: string;
	subagent?: true;
}

export type AwsSignInError =
	/** The AWS CLI is not installed on the computer dev3 runs on. */
	| "no-cli"
	/** The profile is gone from the AWS config, or no longer signs in with SSO. */
	| "no-sso-profile"
	/** Nobody finished it in time. */
	| "timeout"
	| "failed";

export type AwsSignInState =
	/** `url` and `code` appear once the AWS CLI has printed them. */
	| { phase: "running"; url?: string; code?: string; /** The page opened in the browser of the computer dev3 runs on. */ onHost: boolean }
	| { phase: "failed"; error: AwsSignInError }
	/** Done, for a subagent that had already ended: it does not go on by itself. */
	| { phase: "signed-in" };

/** The page and code in what `aws sso login` has printed so far; whole lines only, as a line may arrive in pieces. */
export function readAwsSignInOutput(output: string): { url?: string; code?: string } {
	const text = output.slice(0, output.lastIndexOf("\n") + 1);
	// The CLI gives each of its links a line of its own; one inside a sentence is some other notice's.
	const urls = [...text.matchAll(/^\s*(https:\/\/\S+)\s*$/gm)].map(([, link]) => link);
	const url = urls.find((link) => link.includes("user_code=")) ?? urls[0];
	const code = /^\s*([A-Z0-9]{4}-[A-Z0-9]{4})\s*$/m.exec(text)?.[1];
	return { ...(url ? { url } : {}), ...(code ? { code } : {}) };
}
