import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { MESH_NAME_MAX, type MeshDeviceView, type MeshLinkState, type MeshUserAction, type MeshView } from "../../shared/mesh";
import { confirm } from "../confirm";
import { type TFunction, useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { registerOverlayLayer } from "../utils/overlay-layers";
import SettingsToggle from "./global-settings/SettingsToggle";
import { DialogBody, DialogFooter } from "./RemoteAccessDialog";

const BUTTON = "px-4 py-2 text-sm rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed";
const PRIMARY = `${BUTTON} bg-accent-fill text-white hover:bg-accent-fill-hover`;
const SECONDARY = `${BUTTON} border border-edge text-fg-2 hover:text-fg hover:bg-elevated`;
const GHOST = `${BUTTON} text-fg-2 hover:text-fg hover:bg-overlay-hover`;
const ROW_ACTION = "min-h-6 px-1.5 py-0.5 rounded text-xs text-accent hover:text-accent-emphasis hover:bg-overlay-hover transition-colors disabled:opacity-50";
const INPUT = "w-full px-3 py-2 bg-elevated border border-edge rounded-lg text-fg text-sm outline-none focus:border-accent/40";

const DOT: Record<MeshLinkState, string> = {
	connected: "bg-success",
	connecting: "bg-accent animate-pulse motion-reduce:animate-none",
	unreachable: "bg-warning",
	offline: "bg-fg-muted",
	incompatible: "bg-warning",
};
const STATE_KEY = {
	connected: "mesh.online",
	connecting: "mesh.connecting",
	unreachable: "mesh.unreachable",
	offline: "mesh.offline",
	incompatible: "mesh.incompatible",
} as const satisfies Record<MeshLinkState, string>;

type Page = "home" | "join" | "add";

/** "My machines" in the window behind the QR icon: the person's own dev3 machines, linked directly. */
export default function MeshPanel({ mesh, onClose }: { mesh: MeshView; onClose: () => void }) {
	const t = useT();
	const [page, setPage] = useState<Page>("home");
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState<PanelNote | null>(null);

	async function act(action: MeshUserAction, params: { value?: string; deviceId?: string } = {}): Promise<{ result: string | null } | null> {
		setBusy(true);
		setNote(null);
		try {
			return await api.request.meshAct({ action, ...params });
		} catch (error) {
			setNote({ failed: true, text: action === "join" ? t("mesh.badSecret") : t("mesh.failed", { error: error instanceof Error ? error.message : String(error) }) });
			return null;
		} finally {
			setBusy(false);
		}
	}

	if (mesh.availability === "not-in-build") {
		return (
			<>
				<DialogBody><p className="text-fg-2 text-sm">{t("mesh.notInBuild")}</p></DialogBody>
				<DialogFooter><Spacer /><button type="button" className={GHOST} onClick={onClose}>{t("remote.close")}</button></DialogFooter>
			</>
		);
	}
	const shared = { mesh, act, busy, note, setNote, setPage, onClose };
	if (page === "join" && !mesh.inGroup) return <JoinPage {...shared} />;
	if (page === "add" && mesh.inGroup) return <AddPage {...shared} />;
	return mesh.inGroup ? <GroupPage {...shared} /> : <StartPage {...shared} />;
}

interface PanelNote {
	text: string;
	failed: boolean;
}

interface PageProps {
	mesh: MeshView;
	act: (action: MeshUserAction, params?: { value?: string; deviceId?: string }) => Promise<{ result: string | null } | null>;
	busy: boolean;
	note: PanelNote | null;
	setNote: (note: PanelNote | null) => void;
	setPage: (page: Page) => void;
	onClose: () => void;
}

function StartPage({ mesh, act, busy, note, setPage, onClose }: PageProps) {
	const t = useT();
	return (
		<>
			<DialogBody>
				<p className="text-fg-2 text-sm">{t("mesh.intro")}</p>
				<NameField mesh={mesh} act={act} />
				<Contribute mesh={mesh} act={act} busy={busy} />
				<p className="text-fg-3 text-xs leading-snug">{t("mesh.privacy")}</p>
				<Note note={note} />
			</DialogBody>
			<DialogFooter>
				<button type="button" className={PRIMARY} disabled={busy} onClick={() => void act("create")}>{t("mesh.create")}</button>
				<button type="button" className={SECONDARY} disabled={busy} onClick={() => setPage("join")}>{t("mesh.join")}</button>
				<Spacer />
				<button type="button" className={GHOST} onClick={onClose}>{t("remote.close")}</button>
			</DialogFooter>
		</>
	);
}

function JoinPage({ act, busy, note, setNote, setPage }: PageProps) {
	const t = useT();
	const id = useId();
	const [secret, setSecret] = useState("");
	async function join() {
		if (secret.trim() && (await act("join", { value: secret }))) setPage("home");
	}
	return (
		<>
			<DialogBody>
				<div>
					<label htmlFor={id} className="text-fg-2 text-xs">{t("mesh.secretLabel")}</label>
					<input
						id={id}
						type="password"
						autoComplete="off"
						autoFocus
						value={secret}
						onChange={(event) => setSecret(event.target.value)}
						onKeyDown={(event) => event.key === "Enter" && void join()}
						className={`${INPUT} mt-1 font-mono`}
					/>
					<p className="text-fg-3 text-xs leading-snug mt-1.5">{t("mesh.joinHint")}</p>
				</div>
				<Note note={note} />
			</DialogBody>
			<DialogFooter>
				<button type="button" className={PRIMARY} disabled={busy || !secret.trim()} onClick={() => void join()}>{t("mesh.joinNow")}</button>
				<Spacer />
				<button type="button" className={GHOST} onClick={() => { setNote(null); setPage("home"); }}>{t("mesh.back")}</button>
			</DialogFooter>
		</>
	);
}

function AddPage({ act, busy, note, setPage }: PageProps) {
	const t = useT();
	const [secret, setSecret] = useState<string | null>(null);
	const [qr, setQr] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);

	const read = async () => secret ?? (await act("secret"))?.result ?? null;
	async function copy() {
		const text = await read();
		if (!text) return;
		await navigator.clipboard.writeText(text).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 2000);
		}, () => setSecret(text));
	}
	async function toggleQr() {
		if (qr) return setQr(null);
		const text = await read();
		if (text) setQr(await (await import("qrcode")).toDataURL(text, { margin: 2, width: 320 }));
	}
	return (
		<>
			<DialogBody>
				<h3 className="text-fg text-sm font-semibold">{t("mesh.add")}</h3>
				<p className="text-fg-2 text-sm">{t("mesh.addSteps", { join: t("mesh.join") })}</p>
				{qr && <img src={qr} alt={t("mesh.qrAlt")} className="w-40 h-40 mx-auto rounded-lg streamer-private-media" />}
				<div className="flex items-center gap-2">
					<code className={`flex-1 min-w-0 px-3 py-2 bg-base border border-edge rounded-lg text-fg text-xs ${secret ? "break-all select-all streamer-private" : "truncate"}`}>
						{secret ?? "dev3mesh1-••••••••••••••••••••••••"}
					</code>
					<button type="button" className={SECONDARY} disabled={busy} onClick={async () => setSecret(secret ? null : await read())}>
						{t(secret ? "mesh.hide" : "mesh.show")}
					</button>
				</div>
				<p className="text-fg-3 text-xs">{t("mesh.addTerminal")} <code className="text-fg-2">dev3 mesh join</code></p>
				<Warning>{t("mesh.secretWarning")}</Warning>
				<Note note={note} />
			</DialogBody>
			<DialogFooter>
				<button type="button" className={PRIMARY} disabled={busy} onClick={() => void copy()}>{t(copied ? "mesh.copied" : "mesh.copySecret")}</button>
				<button type="button" className={SECONDARY} disabled={busy} onClick={() => void toggleQr()}>{t(qr ? "mesh.hideQr" : "mesh.showQr")}</button>
				<Spacer />
				<button type="button" className={GHOST} onClick={() => setPage("home")}>{t("mesh.back")}</button>
			</DialogFooter>
		</>
	);
}

function GroupPage({ mesh, act, busy, note, setNote, setPage, onClose }: PageProps) {
	const t = useT();
	const running = mesh.enabled && mesh.availability === "ready";
	const blocked = running && mesh.network?.restricted === true && (!mesh.devices.length || mesh.devices.some(({ state }) => state !== "connected"));
	async function leave() {
		const sure = await confirm({ title: t("mesh.leaveTitle"), message: t("mesh.leaveText"), confirmLabel: t("mesh.leave"), danger: true });
		if (sure) await act("leave");
	}
	return (
		<>
			<DialogBody>
				{mesh.availability === "other-dev3" && <Warning>{t("mesh.otherDev3")}</Warning>}
				{blocked && <Warning title={t("mesh.restrictedTitle")}>{t("mesh.restrictedText")}</Warning>}
				<ul className="rounded-lg bg-base border border-edge divide-y divide-edge/50" aria-label={t("mesh.tab")}>
					<li className="px-3 py-2.5">
						<OwnRow mesh={mesh} act={act} running={running} />
					</li>
					{mesh.devices.map((device) => (
						<li key={device.id} className="px-3 py-2.5">
							<DeviceRow device={device} mesh={mesh} act={act} busy={busy} setNote={setNote} />
						</li>
					))}
				</ul>
				{mesh.devices.length === 0 && <p className="text-fg-3 text-xs leading-snug">{t("mesh.alone")}</p>}
				{mesh.messages.length > 0 && (
					<ul className="space-y-1 text-xs text-fg-2" aria-label={t("mesh.messages")} aria-live="polite">
						{mesh.messages.slice(0, 3).map(({ id, deviceName, text }) => (
							<li key={id} className="break-words line-clamp-3 streamer-private"><b className="text-fg font-medium">{deviceName}:</b> {text}</li>
						))}
					</ul>
				)}
				<Note note={note} />
				<Switch title={t("mesh.enable")} hint={t("mesh.enableHint")} checked={mesh.enabled} busy={busy} onToggle={() => void act(mesh.enabled ? "off" : "on")} />
				<Contribute mesh={mesh} act={act} busy={busy} />
				<details key={String(blocked)} open={blocked}>
					<summary className="cursor-pointer rounded text-fg-2 text-sm hover:text-fg transition-colors">{t("mesh.noDirectLink")}</summary>
					<div className="mt-3 space-y-4">
						<Tunnel mesh={mesh} act={act} busy={busy} />
						<Forward mesh={mesh} act={act} busy={busy} />
					</div>
				</details>
			</DialogBody>
			<DialogFooter>
				<button type="button" className={PRIMARY} disabled={busy} onClick={() => setPage("add")}>{t("mesh.add")}</button>
				<Spacer />
				<button type="button" className={GHOST} disabled={busy} onClick={() => void leave()}>{t("mesh.leave")}</button>
				<button type="button" className={GHOST} onClick={onClose}>{t("remote.close")}</button>
			</DialogFooter>
		</>
	);
}

function OwnRow({ mesh, act, running }: Pick<PageProps, "mesh" | "act"> & { running: boolean }) {
	const t = useT();
	const [renaming, setRenaming] = useState(false);
	const pencil = useRef<HTMLButtonElement>(null);
	const done = () => {
		setRenaming(false);
		requestAnimationFrame(() => pencil.current?.focus());
	};
	const online = running && mesh.network?.online === true;
	if (renaming) return <NameField mesh={mesh} act={act} inline onDone={done} />;
	return (
		<Row
			dot={online ? DOT.connected : running ? DOT.connecting : DOT.offline}
			name={mesh.deviceName}
			detail={sameName(mesh, mesh.deviceName) ? `${t("mesh.thisMachine")} · ${mesh.deviceId.slice(0, 8)}` : t("mesh.thisMachine")}
			state={online ? t("mesh.online") : running ? t("mesh.joiningNetwork") : t("mesh.off")}
			afterName={(
				<button
					ref={pencil}
					type="button"
					data-testid="mesh-rename"
					aria-label={t("mesh.rename")}
					title={t("mesh.rename")}
					onClick={() => setRenaming(true)}
					className="shrink-0 min-w-7 min-h-7 rounded text-fg-3 hover:text-fg hover:bg-overlay-hover transition-colors"
				>
					<span aria-hidden className="text-sm leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{"\uF040"}</span>
				</button>
			)}
		/>
	);
}

function DeviceRow({ device, mesh, act, busy, setNote }: Pick<PageProps, "mesh" | "act" | "busy" | "setNote"> & { device: MeshDeviceView }) {
	const t = useT();
	const [locale] = useLocale();
	const name = device.name ?? t("mesh.unknownMachine");
	async function ping() {
		const { latencyMs } = await api.request.meshPing({ deviceId: device.id }).catch(() => ({ latencyMs: null }));
		setNote(latencyMs === null ? { failed: true, text: t("mesh.noAnswer", { name }) } : { failed: false, text: t("mesh.pingResult", { name, ms: String(latencyMs) }) });
	}
	async function hello() {
		const sent = await act("say", { deviceId: device.id, value: t("mesh.helloText", { name: mesh.deviceName }) });
		const delivered = sent?.result === "delivered";
		if (sent) setNote({ failed: !delivered, text: t(delivered ? "mesh.helloDelivered" : "mesh.helloUnsure", { name }) });
	}
	return (
		<Row
			dot={DOT[device.state]}
			name={name}
			detail={device.name ? [PLATFORM[device.platform], device.version, ...(sameName(mesh, device.name) ? [device.id.slice(0, 8)] : [])].join(" · ") : device.id.slice(0, 8)}
			state={t(STATE_KEY[device.state])}
			warn={device.state === "unreachable" || device.state === "incompatible"}
			more={device.route ? <>{device.latencyMs !== null && `${device.latencyMs} ms · `}<span className={device.route === "member" ? "streamer-private" : undefined}>{routeText(t, device, mesh)}</span></> : device.lastConnectedAt ? t("mesh.lastSeen", { when: ago(device.lastConnectedAt, locale) }) : undefined}
		>
			{device.state === "connected" ? (
				<>
					<button type="button" className={ROW_ACTION} onClick={() => void ping()}>{t("mesh.ping")}</button>
					<button type="button" className={ROW_ACTION} disabled={busy} onClick={() => void hello()}>{t("mesh.hello")}</button>
				</>
			) : device.name && (
				<button type="button" className={ROW_ACTION} disabled={busy} title={t("mesh.forgetHint")} onClick={() => void act("forget", { deviceId: device.id })}>{t("mesh.forget")}</button>
			)}
		</Row>
	);
}

/** Two machines may carry one name; then part of the id tells them apart. */
const sameName = ({ deviceName, devices }: MeshView, name: string): boolean => [deviceName, ...devices.map((device) => device.name)].filter((other) => other === name).length > 1;

const PLATFORM: Record<MeshDeviceView["platform"], string> = { darwin: "macOS", linux: "Linux", win32: "Windows", other: "?" };

function Row({ dot, name, detail, state, more, warn = false, afterName, children }: { dot: string; name: string; detail: string; state: string; more?: ReactNode; warn?: boolean; afterName?: ReactNode; children?: ReactNode }) {
	return (
		<div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:flex-nowrap">
			<span aria-hidden className={`w-2 h-2 rounded-full shrink-0 ${dot}`} />
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-1">
					<span className="text-fg text-sm font-medium truncate streamer-private" title={name}>{name}</span>
					{afterName}
				</div>
				<div className="text-fg-3 text-xs truncate">{detail}</div>
			</div>
			{children && <div className="order-last flex w-full items-center ps-3.5 sm:order-none sm:w-auto sm:shrink-0 sm:ps-0">{children}</div>}
			<div className="text-right shrink-0 text-xs">
				<div className={warn ? "text-warning-strong" : "text-fg-2"}>{state}</div>
				{more && <div className="text-fg-3 tabular-nums">{more}</div>}
			</div>
		</div>
	);
}

function NameField({ mesh, act, inline = false, onDone }: Pick<PageProps, "mesh" | "act"> & { inline?: boolean; onDone?: () => void }) {
	const t = useT();
	const id = useId();
	const input = useRef<HTMLInputElement>(null);
	const [name, setName] = useState(mesh.deviceName);
	const [empty, setEmpty] = useState(false);
	useEffect(() => setName(mesh.deviceName), [mesh.deviceName]);
	useEffect(() => {
		if (inline) input.current?.select();
	}, [inline]);

	async function save(): Promise<void> {
		const next = name.trim();
		if (!next) return setEmpty(true);
		if (next !== mesh.deviceName && !(await act("rename", { value: next }))) return;
		onDone?.();
	}
	function cancel() {
		setEmpty(false);
		setName(mesh.deviceName);
		onDone?.();
	}
	// Escape belongs to the edit while there is one; only then to the window.
	const editing = inline || name !== mesh.deviceName;
	const cancelRef = useRef(cancel);
	cancelRef.current = cancel;
	useEffect(() => {
		if (editing && input.current) return registerOverlayLayer(input.current, () => cancelRef.current(), { passive: true });
	}, [editing]);
	return (
		<div>
			<label htmlFor={id} className="text-fg-2 text-xs">{t("mesh.nameLabel")}</label>
			<div className="flex items-center gap-1 mt-1">
				<input
					ref={input}
					id={id}
					value={name}
					maxLength={MESH_NAME_MAX}
					aria-invalid={empty}
					aria-describedby={empty ? `${id}-error` : undefined}
					onChange={(event) => {
						setName(event.target.value);
						setEmpty(false);
					}}
					onBlur={inline ? undefined : () => void save()}
					onKeyDown={(event) => event.key === "Enter" && void save()}
					className={`${INPUT} min-w-0 flex-1 streamer-private`}
				/>
				{inline && (
					<>
						<button type="button" className={ROW_ACTION} onClick={() => void save()}>{t("mesh.saveName")}</button>
						<button type="button" className={ROW_ACTION} onClick={cancel}>{t("mesh.cancel")}</button>
					</>
				)}
			</div>
			{empty && <p id={`${id}-error`} role="alert" className="text-danger text-xs mt-1">{t("mesh.nameEmpty")}</p>}
		</div>
	);
}

function Contribute({ mesh, act, busy }: Pick<PageProps, "mesh" | "act" | "busy">) {
	const t = useT();
	const status = mesh.network?.online ? ` ${t(mesh.network.helping ? "mesh.contributeHelping" : "mesh.contributeGuest")}` : "";
	return (
		<Switch
			title={t("mesh.contribute")}
			hint={`${t("mesh.contributeHint")}${status}`}
			checked={mesh.contribute}
			busy={busy}
			onToggle={() => void act("contribute", { value: mesh.contribute ? "off" : "on" })}
		/>
	);
}

function Forward({ mesh, act, busy }: Pick<PageProps, "mesh" | "act" | "busy">) {
	const t = useT();
	const { allowed, pairs, bytes } = mesh.forward;
	return (
		<Switch
			title={t("mesh.forward")}
			hint={`${t("mesh.forwardHint")}${allowed ? ` ${t("mesh.forwardNow", { pairs: String(pairs), mb: (bytes / 1e6).toFixed(1) })}` : ""}`}
			checked={allowed}
			busy={busy}
			onToggle={() => void act("forward", { value: allowed ? "off" : "on" })}
		/>
	);
}

function routeText(t: TFunction, { route, via }: MeshDeviceView, { devices }: MeshView): string {
	if (route === "member") return t("mesh.routeMember", { name: devices.find(({ id }) => id === via)?.name ?? "?" });
	return t(route === "direct" ? "mesh.routeDirect" : "mesh.routeCloudflare");
}

function Tunnel({ mesh, act, busy }: Pick<PageProps, "mesh" | "act" | "busy">) {
	const t = useT();
	const { allowed, state, problem, retryInMinutes } = mesh.tunnel;
	const status = !allowed ? null : problem === "no-cloudflared" ? "mesh.tunnelNoCloudflared" : problem === "own-command" ? "mesh.tunnelOwnCommand" : problem === "refused" ? "mesh.tunnelRefused" : state === "open" ? "mesh.tunnelOpen" : state === "opening" ? "mesh.tunnelOpening" : "mesh.tunnelClosed";
	return (
		<Switch
			title={t("mesh.tunnel")}
			hint={`${t("mesh.tunnelHint")}${status === "mesh.tunnelRefused" ? ` ${t.plural(status, retryInMinutes ?? 1)}` : status ? ` ${t(status)}` : ""}`}
			checked={allowed}
			busy={busy}
			onToggle={() => void act("tunnel", { value: allowed ? "off" : "on" })}
		/>
	);
}

function Switch({ title, hint, checked, busy, onToggle }: { title: string; hint: string; checked: boolean; busy: boolean; onToggle: () => void }) {
	return (
		<div className="flex items-start gap-3">
			<div className="flex-1">
				<p className="text-fg text-sm font-medium">{title}</p>
				<p className="text-fg-3 text-xs leading-snug mt-0.5">{hint}</p>
			</div>
			<SettingsToggle checked={checked} disabled={busy} ariaLabel={title} onToggle={onToggle} />
		</div>
	);
}

function Warning({ title, children }: { title?: string; children: ReactNode }) {
	return (
		<div className="rounded-lg bg-warning/10 border border-warning/20 px-3 py-2.5 text-warning-strong">
			{title && <p className="text-sm font-medium mb-0.5">{title}</p>}
			<p className="text-xs leading-snug">{children}</p>
		</div>
	);
}

function Note({ note }: { note: PanelNote | null }) {
	return <p role="status" className={note ? `text-xs leading-snug break-words ${note.failed ? "text-danger" : "text-fg-2"}` : "sr-only"}>{note?.text}</p>;
}

const Spacer = () => <span className="flex-1" />;

function ago(at: number, locale: string): string {
	const minutes = Math.round((at - Date.now()) / 60_000);
	const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	if (minutes > -60) return format.format(minutes, "minute");
	return minutes > -1440 ? format.format(Math.round(minutes / 60), "hour") : format.format(Math.round(minutes / 1440), "day");
}
