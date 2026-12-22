import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { type AwsProfileList, awsFileStyle, mergeAwsProfiles, parseAwsProfiles } from "../shared/aws-profiles";
import { createLogger } from "./logger";

const log = createLogger("aws-profiles");

function readOptional(path: string): string | null {
	try {
		return readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
		throw error;
	}
}

/**
 * The profiles a Bedrock sign-in can pick. Default: `~/.aws/config` + `~/.aws/credentials` under `home`,
 * the files the harness worker's AWS SDK reads (it never sees the shell's `AWS_*`). A chosen file is
 * read alone, and the answer says which variable points the SDK at it.
 */
export function listAwsProfiles(configFile?: string | null, home: string = homedir()): AwsProfileList {
	if (configFile) {
		if (!isAbsolute(configFile)) return { profiles: [], source: { kind: "default" }, error: "Choose the file by its full path." };
		let text: string | null;
		try {
			text = readOptional(configFile);
		} catch (error) {
			log.warn("Could not read the chosen AWS config file", { error: String((error as Error)?.message ?? error) });
			return { profiles: [], source: { kind: "default" }, error: `Could not read ${configFile}` };
		}
		if (text === null) return { profiles: [], source: { kind: "default" }, error: `${configFile} does not exist` };
		const style = awsFileStyle(text);
		return {
			profiles: mergeAwsProfiles(parseAwsProfiles(text, style)),
			source: { kind: "file", path: configFile, envKey: style === "config" ? "AWS_CONFIG_FILE" : "AWS_SHARED_CREDENTIALS_FILE" },
		};
	}
	const lists = [];
	let error: string | undefined;
	for (const [file, style] of [["config", "config"], ["credentials", "credentials"]] as const) {
		try {
			const text = readOptional(join(home, ".aws", file));
			if (text !== null) lists.push(parseAwsProfiles(text, style));
		} catch (failure) {
			log.warn("Could not read an AWS shared file", { file, error: String((failure as Error)?.message ?? failure) });
			error = `Could not read ~/.aws/${file}`;
		}
	}
	return { profiles: mergeAwsProfiles(...lists), source: { kind: "default" }, ...(error ? { error } : {}) };
}
