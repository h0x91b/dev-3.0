import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AWS_FILE_ENV_KEYS, bedrockProfileEnv } from "../shared/aws-profiles";
import type { AwsFileEnv, BedrockAccount } from "../shared/bedrock-accounts";
import { accountOwnName } from "../shared/harness-account-label";
import { createHarnessAccountDir, defaultHarnessAccountsRoot, discardHarnessAccountDir, harnessAccountDir, listHarnessAccounts, registerHarnessAccount, renameHarnessAccount } from "./harness/accounts";
import { createLogger } from "./logger";

const log = createLogger("bedrock-accounts");
const PROVIDER = "amazon-bedrock";

function storedEnv(root: string, id: string): Record<string, string> {
	try {
		const auth = JSON.parse(readFileSync(join(harnessAccountDir(root, id), "auth.json"), "utf8")) as Record<string, { env?: unknown } | undefined>;
		return bedrockProfileEnv(auth[PROVIDER]?.env);
	} catch (error) {
		log.warn("Could not read an Amazon Bedrock account", { accountId: id.slice(0, 8), error: String(error) });
		return {};
	}
}

/** The dev3 accounts that name an AWS profile, dev3 Agent on or off: a terminal agent can run on each of them. */
export function listBedrockAccounts(root: string = defaultHarnessAccountsRoot()): BedrockAccount[] {
	return listHarnessAccounts(root).accounts.flatMap((account) => {
		const awsProfile = account.signIns.find(({ provider }) => provider === PROVIDER)?.awsProfile;
		if (!awsProfile) return [];
		const env = storedEnv(root, account.id);
		const awsFiles: AwsFileEnv = Object.fromEntries(AWS_FILE_ENV_KEYS.flatMap((key) => (env[key] ? [[key, env[key]]] : [])));
		return [{
			id: account.id,
			name: accountOwnName(account) ?? awsProfile,
			awsProfile,
			...(env.AWS_REGION ? { region: env.AWS_REGION } : {}),
			...(Object.keys(awsFiles).length > 0 ? { awsFiles } : {}),
		}];
	});
}

export interface NewBedrockAccount {
	awsProfile: string;
	/** `AWS_REGION` and the file variables; anything else is dropped. */
	env?: Record<string, string>;
	name?: string;
}

/**
 * Stores what the harness's own "AWS profile" sign-in stores: which profile, never a key. It needs no worker, so it works
 * with dev3 Agent switched off. An account already on the same profile, region and files is answered instead of doubled.
 */
export function addBedrockAccount(params: NewBedrockAccount, root: string = defaultHarnessAccountsRoot()): BedrockAccount {
	const awsProfile = params.awsProfile.trim();
	if (!awsProfile) throw new Error("An Amazon Bedrock account needs an AWS profile.");
	const env = bedrockProfileEnv(params.env);
	const name = params.name?.trim();
	const same = listBedrockAccounts(root).find((account) => account.awsProfile === awsProfile && account.region === env.AWS_REGION && AWS_FILE_ENV_KEYS.every((key) => account.awsFiles?.[key] === env[key]));
	if (same) {
		if (!name || name === same.name) return same;
		renameHarnessAccount(same.id, name, root);
		return { ...same, name };
	}
	const id = createHarnessAccountDir(root);
	try {
		writeFileSync(join(harnessAccountDir(root, id), "auth.json"), JSON.stringify({ [PROVIDER]: { type: "api_key", env: { AWS_PROFILE: awsProfile, ...env } } }, null, 2), { mode: 0o600 });
		registerHarnessAccount(id, `Amazon Bedrock · ${awsProfile}`, root);
	} catch (error) {
		discardHarnessAccountDir(id, root);
		throw error;
	}
	if (name && name !== awsProfile) renameHarnessAccount(id, name, root);
	const added = listBedrockAccounts(root).find((account) => account.id === id);
	if (!added) throw new Error("The Amazon Bedrock account could not be read back.");
	return added;
}
