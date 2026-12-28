import { useEffect, useState } from "react";
import type { AwsProfileList } from "../../../shared/aws-profiles";
import { openFilePicker } from "../../folder-picker";
import type { TFunction } from "../../i18n";
import { api } from "../../rpc";
import Select from "../Select";
import { errorText, PRIMARY, SMALL_ACTION } from "./sign-in-form";

/**
 * Bedrock's "AWS profile" step: the profiles in the AWS files as a searchable list (any name may be
 * typed), the region the profile sets, and a way to read another config file. The profile name is
 * the answer; region and file travel beside it and are stored with the sign-in.
 */
export default function AwsProfileForm({ onAnswer, submitLabel, busy = false, named = false, t }: {
	/** `name` is empty unless the user typed one: an account already there keeps its own. */
	onAnswer: (value: string, env: Record<string, string>, name: string) => void;
	submitLabel?: string;
	busy?: boolean;
	/** Asks for the account's own name too, filled in from the profile until the user types one. */
	named?: boolean;
	t: TFunction;
}) {
	const [configFile, setConfigFile] = useState<string | null>(null);
	const [list, setList] = useState<AwsProfileList | null>(null);
	const [profile, setProfile] = useState("");
	const [region, setRegion] = useState("");
	const [ownName, setOwnName] = useState<string | null>(null);
	useEffect(() => {
		let live = true;
		// A profile from the other files is not one this file names: start the pick over.
		setList(null);
		setProfile("");
		setRegion("");
		api.request.listAwsProfiles({ configFile }).then(
			(next) => live && setList(next),
			(err) => live && setList({ profiles: [], source: { kind: "default" }, error: errorText(err) }),
		);
		return () => {
			live = false;
		};
	}, [configFile]);

	const profiles = list?.profiles ?? [];
	const pick = (name: string) => {
		setProfile(name);
		const known = profiles.find((p) => p.name === name);
		if (known) setRegion(known.region ?? "");
	};
	const chooseFile = () =>
		void openFilePicker({ title: t("harnessSignIn.awsFilePickerTitle"), initialPath: configFile, showHidden: true }).then((path) => {
			if (path) setConfigFile(path);
		});
	const source = list?.source;
	const [sourceBefore, sourceAfter] = t("harnessSignIn.awsSourceFile", { path: "\u0000" }).split("\u0000");

	return (
		<form
			className="space-y-3"
			data-testid="harness-sign-in-aws-profile"
			onSubmit={(event) => {
				event.preventDefault();
				const name = profile.trim();
				if (!name) return;
				const env: Record<string, string> = {};
				if (region.trim()) env.AWS_REGION = region.trim();
				if (source?.kind === "file") env[source.envKey] = source.path;
				onAnswer(name, env, ownName?.trim() ?? "");
			}}
		>
			<div className="space-y-1.5">
				<label htmlFor="harness-aws-profile" className="block text-fg text-sm">
					{t("harnessSignIn.awsProfile")}
				</label>
				<Select
					id="harness-aws-profile"
					value={profile}
					options={profiles.map((p) => ({ value: p.name, label: p.name }))}
					onChange={pick}
					triggerClassName="!bg-base"
					allowCustom
					preferPrefixMatch
					privateValues
					placeholder={list ? t("harnessSignIn.awsProfileChoose") : t("harnessSignIn.awsProfilesLoading")}
					searchPlaceholder={t("harnessSignIn.awsProfileSearch")}
					searchLabel={t("harnessSignIn.awsProfile")}
					customOptionLabel={(name) => t("harnessSignIn.awsProfileUseTyped", { name })}
					emptyLabel={t("harnessSignIn.awsProfileNone")}
					renderOption={(option, where) => {
						const r = profiles.find((p) => p.name === option.value)?.region;
						return (
							<span className="flex w-full min-w-0 items-baseline gap-2">
								<span className="truncate streamer-private">{option.label}</span>
								{r && where === "row" ? <span className="ml-auto shrink-0 text-fg-3 text-xs tabular-nums">{r}</span> : null}
							</span>
						);
					}}
				/>
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-fg-3 text-xs">
					<span className="min-w-0 break-all" data-testid="harness-aws-profile-source">
						{source?.kind === "file" ? (
							<>
								{sourceBefore}
								<span className="streamer-private">{source.path}</span>
								{sourceAfter}
							</>
						) : (
							t("harnessSignIn.awsSourceDefault")
						)}
					</span>
					<button type="button" onClick={chooseFile} className={SMALL_ACTION} data-testid="harness-aws-choose-file">
						{t("harnessSignIn.awsChooseFile")}
					</button>
					{configFile ? (
						<button type="button" onClick={() => setConfigFile(null)} className={SMALL_ACTION} data-testid="harness-aws-use-default">
							{t("harnessSignIn.awsUseDefault")}
						</button>
					) : null}
				</div>
				{list?.error ? (
					<p role="alert" className="text-danger text-xs break-words streamer-private">
						{list.error}
					</p>
				) : null}
			</div>
			<div className="space-y-1.5">
				<label htmlFor="harness-aws-region" className="block text-fg text-sm">
					{t("harnessSignIn.awsRegion")}
				</label>
				<input
					id="harness-aws-region"
					type="text"
					value={region}
					autoComplete="off"
					spellCheck={false}
					aria-describedby="harness-aws-region-hint"
					onChange={(event) => setRegion(event.target.value)}
					className="w-full text-sm"
				/>
				<p id="harness-aws-region-hint" className="text-fg-3 text-xs">
					{t("harnessSignIn.awsRegionHint")}
				</p>
			</div>
			{named ? (
				<div className="space-y-1.5">
					<label htmlFor="bedrock-account-name" className="block text-fg text-sm">
						{t("bedrockAccounts.name")}
					</label>
					<input
						id="bedrock-account-name"
						type="text"
						value={ownName ?? profile}
						autoComplete="off"
						spellCheck={false}
						onChange={(event) => setOwnName(event.target.value)}
						className="w-full text-sm streamer-private"
					/>
				</div>
			) : null}
			<div className="flex justify-end">
				<button type="submit" disabled={busy || !profile.trim()} className={PRIMARY} data-testid="harness-aws-submit">
					{submitLabel ?? t("harnessSignIn.submit")}
				</button>
			</div>
		</form>
	);
}
