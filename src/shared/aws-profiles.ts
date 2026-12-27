/**
 * AWS shared config files (`~/.aws/config`, `~/.aws/credentials`) read for their profile names and
 * regions only: the dev3 harness's Amazon Bedrock sign-in offers them as a pick-list. No key, token
 * or other value ever leaves this module.
 */

export interface AwsProfile {
	name: string;
	/** The profile's `region`, when its file sets one. */
	region?: string;
}

/** Where the listed profiles came from: the default files, or one file the user chose. */
export type AwsProfileSource =
	| { kind: "default" }
	/** `envKey` is the variable that points the AWS SDK at this file. */
	| { kind: "file"; path: string; envKey: "AWS_CONFIG_FILE" | "AWS_SHARED_CREDENTIALS_FILE" };

export interface AwsProfileList {
	profiles: AwsProfile[];
	source: AwsProfileSource;
	/** Set when a file could not be read; the list then holds what the other files had. */
	error?: string;
}

/** The variables a Bedrock profile sign-in may store beside `AWS_PROFILE`. Anything else is dropped. */
export const BEDROCK_PROFILE_ENV_KEYS = ["AWS_REGION", "AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE"] as const;

/** The file variables the AWS SDK reads from the process env only, so the harness worker must carry them. */
export const AWS_FILE_ENV_KEYS = ["AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE"] as const;

/** `env` narrowed to `BEDROCK_PROFILE_ENV_KEYS`, blank values dropped. */
export function bedrockProfileEnv(env: unknown): Record<string, string> {
	if (!env || typeof env !== "object" || Array.isArray(env)) return {};
	const out: Record<string, string> = {};
	for (const key of BEDROCK_PROFILE_ENV_KEYS) {
		const value = (env as Record<string, unknown>)[key];
		if (typeof value === "string" && value.trim()) out[key] = value.trim();
	}
	return out;
}

interface Section {
	header: string;
	keys: Map<string, string>;
}

function sections(text: string): Section[] {
	const out: Section[] = [];
	let current: Section | null = null;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith("#") || line.startsWith(";")) continue;
		const header = /^\[([^\]]+)\]\s*(?:[#;].*)?$/.exec(line);
		if (header) {
			current = { header: header[1].trim(), keys: new Map() };
			out.push(current);
			continue;
		}
		const pair = /^([^=]+?)\s*=\s*(.*)$/.exec(line);
		if (current && pair) current.keys.set(pair[1].trim().toLowerCase(), pair[2].trim());
	}
	return out;
}

/** The profile a config file's section is for, or null for any other section. As in the AWS CLI, its name may be quoted. */
function configProfile(header: string): string | null {
	return header === "default" ? header : (/^profile\s+(["']?)(.+)\1$/.exec(header)?.[2].trim() ?? null);
}

/**
 * Profiles in one file. A config file names them `[profile x]` (and `[default]`); a credentials file
 * names them `[x]`. Other config sections (`[sso-session x]`, `[services x]`) are not profiles.
 */
export function parseAwsProfiles(text: string, style: "config" | "credentials"): AwsProfile[] {
	const profiles: AwsProfile[] = [];
	for (const section of sections(text)) {
		const name = style === "credentials" ? section.header : configProfile(section.header);
		if (!name) continue;
		const region = section.keys.get("region");
		profiles.push(region ? { name, region } : { name });
	}
	return profiles;
}

/**
 * What `aws sso login` needs for `profile`: the profile itself, or the one its `source_profile` chain gets its credentials
 * from, and the SSO session behind it, which profiles share. Null when no SSO is involved.
 */
export function awsSsoLogin(configText: string, profile: string): { profile: string; session: string } | null {
	const all = sections(configText);
	const seen = new Set<string>();
	for (let name: string | undefined = profile; name && !seen.has(name); ) {
		seen.add(name);
		const keys: Map<string, string> | undefined = all.find(({ header }) => configProfile(header) === name)?.keys;
		const session = keys?.get("sso_session") ?? keys?.get("sso_start_url");
		if (session) return { profile: name, session };
		name = keys?.get("source_profile");
	}
	return null;
}

/** How a user-chosen file is read: `[profile x]` headers or any `region`/`sso_*` key make it a config file. */
export function awsFileStyle(text: string): "config" | "credentials" {
	const all = sections(text);
	// Only a config file has these headers; a credentials file may still carry `region`, so keys decide after them.
	if (all.some((s) => /^(profile|sso-session)\s/.test(s.header))) return "config";
	return all.some((s) => s.keys.has("aws_access_key_id") || s.keys.has("aws_secret_access_key")) ? "credentials" : "config";
}

/** One list from several files: first file wins a name, a later file fills in a missing region. */
export function mergeAwsProfiles(...lists: AwsProfile[][]): AwsProfile[] {
	const byName = new Map<string, AwsProfile>();
	for (const list of lists) {
		for (const profile of list) {
			const seen = byName.get(profile.name);
			if (!seen) byName.set(profile.name, { ...profile });
			else if (!seen.region && profile.region) seen.region = profile.region;
		}
	}
	return [...byName.values()].sort((a, b) => (a.name === "default" ? -1 : b.name === "default" ? 1 : a.name.localeCompare(b.name)));
}
