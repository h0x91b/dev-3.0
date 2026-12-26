import { useEffect, useRef, useState } from "react";
import type { AwsProfile } from "../../shared/aws-profiles";
import { agentBedrockProfiles } from "../../shared/llm-provider";
import type { BedrockProfile, CodingAgent } from "../../shared/types";
import { useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import Select from "./Select";

const NONE = "none";
const INHERIT = "inherit";
const SAVED = "saved:";
const FOUND = "found:";

export interface AwsProfiles {
	/** What the agent already offers. */
	saved: BedrockProfile[];
	/** The rest of the profiles in this computer's AWS files. */
	found: AwsProfile[];
	/** Puts a found profile on the agent and answers the name a launch picks it by. */
	save: (profile: AwsProfile) => Promise<string>;
}

/** The profiles in this computer's AWS files, read once while `wanted`. */
export function useAwsFileProfiles(wanted: boolean): AwsProfile[] {
	const [files, setFiles] = useState<AwsProfile[]>([]);
	useEffect(() => {
		if (!wanted) return;
		let alive = true;
		api.request.listAwsProfiles({}).then(
			({ profiles, error }) => {
				if (error) console.warn("[aws-profile] Part of the AWS files could not be read");
				if (alive) setFiles(profiles);
			},
			(error) => console.warn("[aws-profile] Could not list the AWS profiles", error),
		);
		return () => {
			alive = false;
		};
	}, [wanted]);
	return files;
}

/** The AWS profiles a Bedrock agent can run on: its own list, then those in the AWS files. No agent, no profiles. */
export function useAwsProfiles(agent: CodingAgent | undefined): AwsProfiles {
	const files = useAwsFileProfiles(!!agent);
	// A profile saved here counts at once: the agent list that carries it arrives by its own push.
	const [added, setAdded] = useState<{ agentId: string; entry: BedrockProfile }[]>([]);
	const listed = agentBedrockProfiles(agent);
	const saved = [...listed, ...added.filter(({ agentId, entry }) => agentId === agent?.id && !listed.some(({ name }) => name === entry.name)).map(({ entry }) => entry)];
	return {
		saved,
		found: agent ? files.filter(({ name }) => !saved.some(({ awsProfile }) => awsProfile.trim() === name)) : [],
		save: async ({ name: awsProfile, region }) => {
			if (!agent) throw new Error("No agent to save an AWS profile on");
			const { name } = await api.request.addAgentAwsProfile({ agentId: agent.id, awsProfile, region });
			setAdded((all) => [...all, { agentId: agent.id, entry: { name, awsProfile, region } }]);
			return name;
		},
	};
}

/** Which AWS account a Bedrock launch runs on. It stands where the login stands for other agents. */
export default function AwsProfileField({ id, profiles, value, inheritLabel, onChange, onPickFound }: {
	id: string;
	profiles: AwsProfiles;
	/** undefined = inherited, or not picked yet; null = none. */
	value: string | null | undefined;
	inheritLabel?: string;
	onChange: (profile: string | null | undefined) => void;
	/** Takes a found profile itself: Settings saves its whole agent list, and would write over one saved here. */
	onPickFound?: (profile: AwsProfile) => void;
}) {
	const t = useT();
	// The newest pick. One still being saved shows only once a launch would send it, and never over a later pick.
	const newest = useRef(0);
	// A save answers later: the caller's other fields may have changed by then.
	const latestChange = useRef(onChange);
	latestChange.current = onChange;
	useEffect(() => () => void newest.current++, []);
	const inherits = inheritLabel !== undefined;
	const details = (...parts: (string | undefined)[]) => [...new Set(parts.filter(Boolean))].join(" · ");
	const pick = (picked: string) => {
		const own = ++newest.current;
		if (picked === INHERIT) return onChange(undefined);
		if (picked === NONE) return onChange(null);
		if (picked.startsWith(SAVED)) return onChange(picked.slice(SAVED.length));
		const profile = profiles.found.find(({ name }) => name === picked.slice(FOUND.length));
		if (!profile) return;
		if (onPickFound) return onPickFound(profile);
		profiles.save(profile).then(
			(name) => own === newest.current && latestChange.current(name),
			(error) => {
				console.warn("[aws-profile] Could not save a found profile", error);
				toast.error(t("launch.awsProfileSaveFailed"), { source: "settings" });
			},
		);
	};
	return (
		<div className="min-w-0 basis-64 grow flex items-center gap-2">
			<label htmlFor={id} className="text-xs text-fg-3 shrink-0">{t("launch.awsProfile")}</label>
			<div className="min-w-0 flex-1">
				<Select
					id={id}
					value={value === undefined && inherits ? INHERIT : value ? `${SAVED}${value}` : NONE}
					options={[
						...(inherits ? [{ value: INHERIT, label: inheritLabel }] : []),
						{ value: NONE, label: t("launch.awsProfileNone") },
						...profiles.saved.map((entry) => ({ value: `${SAVED}${entry.name}`, label: details(entry.name, entry.awsProfile, entry.region) })),
						// A default whose entry is gone: shown as it is stored, never as None.
						...(value && !profiles.saved.some(({ name }) => name === value) ? [{ value: `${SAVED}${value}`, label: value }] : []),
						...profiles.found.map((profile) => ({ value: `${FOUND}${profile.name}`, label: details(profile.name, profile.region), section: t("launch.awsProfilesFound") })),
					]}
					searchable={profiles.saved.length + profiles.found.length > 7}
					searchLabel={t("launch.awsProfile")}
					renderOption={(option) => <span className={option.value === NONE || option.value === INHERIT ? "" : "streamer-private"}>{option.label}</span>}
					privateValues
					onChange={pick}
				/>
			</div>
		</div>
	);
}
