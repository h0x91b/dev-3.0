import { createInterface } from "node:readline";
import { CLI_EXIT_CODE_MESH_UNAVAILABLE, CLI_EXIT_CODE_MESH_USER_ONLY } from "../../shared/cli-exit-codes";
import { MESH_UNAVAILABLE_PREFIX, MESH_USER_ONLY_PREFIX, type MeshDeviceView, type MeshUserAction, type MeshView } from "../../shared/mesh";
import type { ParsedArgs } from "../args";
import type { CliContext } from "../context";
import { rejectUnknownFlags } from "../flag-validation";
import { exitError, exitUsage, printTable } from "../output";
import { sendRequest } from "../socket-client";

const USAGE = `dev3 mesh: a private link between your own dev3 machines (closed beta)

  dev3 mesh [status] [--json]        This machine, its network and the machines of its group
  dev3 mesh create                   Create a group and connect
  dev3 mesh join                     Join a group; asks for its secret and does not show it
  dev3 mesh secret                   Show the secret to give to another machine of yours
  dev3 mesh leave                    Leave the group and delete its secret here
  dev3 mesh on | off                 Connect, or stop everything and keep the group
  dev3 mesh contribute on | off      Contribute to public DHT network
  dev3 mesh tunnel on | off          May open a Cloudflare tunnel to this machine when there is no direct link
  dev3 mesh forward on | off         Pass traffic on between two of your machines that cannot reach each other
  dev3 mesh rename <name>            Name this machine
  dev3 mesh ping <machine>           Time there and back
  dev3 mesh say <machine> <text>     Send a short text
  dev3 mesh forget <machine>         Take a machine off the list

<machine> is a name or the start of an id. Everything but status and ping is only for the user:
a terminal outside any task (else exit 66). Exit 67: not unlocked, or not in this build.
Machines find each other over a public network: strangers' computers there see your IP address
and a random code. With "contribute" on, this one may also answer their lookups and keep small
records for them. With "tunnel" on, a machine that cannot be reached directly is met through
Cloudflare: it sees both IP addresses, the times and the amount of data, never the content.
`;

const STATE_TEXT: Record<MeshDeviceView["state"], string> = {
	connected: "online",
	connecting: "connecting",
	unreachable: "found, no direct link",
	offline: "offline",
	incompatible: "another dev3 version",
};

/** dev3 itself tries for 90 seconds, over a connection that breaks and comes back. */
const CALL_TIMEOUT_MS = 100_000;

type Call = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

export async function handleMesh(subcommand: string | undefined, args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	const taskId = context?.taskId ?? process.env.DEV3_TASK_ID;
	const terminal = process.stdin.isTTY === true;
	const call: Call = async (method, params = {}) => {
		const resp = await sendRequest(socketPath, method, { ...params, terminal, ...(taskId ? { sourceTaskId: taskId } : {}) }, { timeoutMs: CALL_TIMEOUT_MS });
		if (resp.ok) return resp.data;
		const error = resp.error ?? "The mesh command failed";
		if (error.startsWith(MESH_USER_ONLY_PREFIX)) exitError(error.slice(MESH_USER_ONLY_PREFIX.length), undefined, CLI_EXIT_CODE_MESH_USER_ONLY);
		if (error.startsWith(MESH_UNAVAILABLE_PREFIX)) exitError(error.slice(MESH_UNAVAILABLE_PREFIX.length), undefined, CLI_EXIT_CODE_MESH_UNAVAILABLE);
		return exitError(error);
	};
	const act = async (action: MeshUserAction, params: { value?: string; deviceId?: string } = {}) => ((await call("mesh.act", { action, ...params })) as { result: string | null }).result;
	const say = (text: string) => void process.stdout.write(`${text}\n`);
	const [first, ...rest] = args.positional;
	rejectUnknownFlags(args, subcommand === undefined || subcommand === "status" ? ["json"] : []);

	switch (subcommand) {
		case undefined:
		case "status": {
			const view = await readView(call);
			return "json" in args.flags ? say(JSON.stringify(view, null, 2)) : printStatus(view);
		}
		case "unlock":
			await act("unlock");
			return say("The mesh beta is open on this machine. Nothing runs yet: dev3 mesh create, or dev3 mesh join.");
		case "create":
			await act("create");
			return say("Group created. dev3 mesh secret shows what the other machine needs.");
		case "join": {
			if (first !== undefined) exitUsage("The secret is not an argument: it would stay in the shell history. Run `dev3 mesh join` and paste it when asked.");
			// Refused before the question, not after the secret was typed.
			if (taskId || !terminal) exitError("Only the user can join a group, in a terminal outside any task.", undefined, CLI_EXIT_CODE_MESH_USER_ONLY);
			await act("join", { value: await askHidden("Group secret (not shown): ") });
			return say("Joined. Finding the other machines can take about 20 seconds: dev3 mesh status");
		}
		case "secret": {
			const secret = await act("secret");
			process.stderr.write("Anyone with this secret can join your group. Give it only to your own machines.\n");
			return say(secret ?? "");
		}
		case "leave":
			await act("leave");
			return say("Left the group. Its secret is deleted from this machine.");
		case "on":
		case "off":
			await act(subcommand);
			return say(subcommand === "on" ? "The mesh is on." : "The mesh is off. The group stays.");
		case "contribute":
			if (first !== "on" && first !== "off") exitUsage("Usage: dev3 mesh contribute on|off");
			await act("contribute", { value: first });
			return say(`Contribute to public DHT network: ${first}`);
		case "tunnel":
			if (first !== "on" && first !== "off") exitUsage("Usage: dev3 mesh tunnel on|off");
			await act("tunnel", { value: first });
			return say(first === "on" ? "This machine may open a Cloudflare tunnel when there is no direct link." : "This machine opens no tunnel.");
		case "forward":
			if (first !== "on" && first !== "off") exitUsage("Usage: dev3 mesh forward on|off");
			await act("forward", { value: first });
			return say(first === "on" ? "This machine passes encrypted traffic on between your other machines." : "This machine passes nothing on.");
		case "rename":
			if (!first) exitUsage("Usage: dev3 mesh rename <name>");
			await act("rename", { value: args.positional.join(" ") });
			return say("Renamed.");
		case "ping": {
			const device = pick(await readView(call), first, "Usage: dev3 mesh ping <machine>");
			const { latencyMs } = (await call("mesh.ping", { deviceId: device.id })) as { latencyMs: number | null };
			return latencyMs === null ? exitError(`No answer from ${nameOf(device)}: ${STATE_TEXT[device.state]}`) : say(`${nameOf(device)}: ${latencyMs} ms`);
		}
		case "say": {
			const usage = "Usage: dev3 mesh say <machine> <text>";
			if (!rest.length) exitUsage(usage);
			const device = pick(await readView(call), first, usage);
			const outcome = await act("say", { deviceId: device.id, value: rest.join(" ") });
			if (outcome === "delivered") return say("Delivered.");
			return exitError(outcome === "not-sent" ? `Not sent: ${nameOf(device)} is not connected` : "Sent, but not confirmed. It may or may not have arrived.");
		}
		case "forget": {
			const device = pick(await readView(call), first, "Usage: dev3 mesh forget <machine>");
			await act("forget", { deviceId: device.id });
			return say(`${nameOf(device)} is off the list. It comes back if it still has the secret.`);
		}
		case "help":
			return void process.stdout.write(USAGE);
		default:
			exitUsage(`Unknown subcommand: mesh ${subcommand}\n\n${USAGE}`);
	}
}

async function readView(call: Call): Promise<MeshView> {
	const view = (await call("mesh.status")) as MeshView | null;
	return view ?? exitError("The mesh is a closed beta and is not unlocked on this machine.", undefined, CLI_EXIT_CODE_MESH_UNAVAILABLE);
}

function pick(view: MeshView, wanted: string | undefined, usage: string): MeshDeviceView {
	if (!wanted) exitUsage(usage);
	const found = view.devices.filter(({ id, name }) => name?.toLowerCase() === wanted.toLowerCase() || (wanted.length >= 4 && id.startsWith(wanted.toLowerCase())));
	if (found.length === 1) return found[0];
	return exitError(found.length ? `Several machines match "${wanted}". Use the id from dev3 mesh status.` : `No machine "${wanted}". dev3 mesh status lists them.`);
}

const nameOf = ({ id, name }: MeshDeviceView): string => name ?? id.slice(0, 8);

function networkText({ enabled, inGroup, availability, network }: MeshView): string {
	if (availability === "not-in-build") return "not in this build of dev3";
	if (!inGroup) return "in no group";
	if (!enabled) return "off";
	if (availability === "other-dev3") return "runs in another dev3 on this computer";
	if (!network?.online) return "connecting to the public network (this can take about 20 seconds)";
	return `on, ${network.helping ? "helping the public DHT" : "guest in the public DHT"}`;
}

function routeText({ route, via }: MeshDeviceView, { devices }: MeshView): string {
	const middle = devices.find(({ id }) => id === via);
	return route === "member" ? `via ${middle ? nameOf(middle) : "?"}` : (route ?? "");
}

function tunnelText({ tunnel }: MeshView): string {
	if (!tunnel.allowed) return "off";
	if (tunnel.problem === "no-cloudflared") return "on, but cloudflared is not installed";
	if (tunnel.problem === "own-command") return "on, but not used: the remote access runs a tunnel command of your own";
	if (tunnel.problem === "refused") return `on, but Cloudflare gives no tunnel right now; next try in ${tunnel.retryInMinutes} min`;
	return { closed: "on, none open now", opening: "opening", open: "open" }[tunnel.state];
}

function printStatus(view: MeshView): void {
	const lines = [
		`This machine: ${view.deviceName}${view.deviceId ? ` (${view.deviceId.slice(0, 8)})` : ""}`,
		`Mesh:         ${networkText(view)}`,
		`Contribute to public DHT network: ${view.contribute ? "on" : "off"}`,
	];
	lines.push(`Cloudflare tunnel when there is no direct link: ${tunnelText(view)}`);
	const { allowed, pairs, bytes } = view.forward;
	lines.push(`Passing traffic on between other machines: ${allowed ? `on, ${pairs} now, ${(bytes / 1e6).toFixed(1)} MB so far` : "off"}`);
	if (view.network?.restricted) lines.push("Your network (often a VPN or an office) blocks some direct links. Without the VPN they connect again by themselves; a Cloudflare tunnel on one of them works with it too.");
	process.stdout.write(`${lines.join("\n")}\n`);
	if (view.devices.length) {
		process.stdout.write("\n");
		printTable(
			["ID", "NAME", "STATE", "ROUTE", "PING", "SYSTEM", "DEV3", "LAST SEEN"],
			view.devices.map((device) => [
				device.id.slice(0, 8), device.name ?? "?", STATE_TEXT[device.state], routeText(device, view), device.latencyMs === null ? "" : `${device.latencyMs} ms`,
				`${device.platform} ${device.arch}`, device.version, device.lastConnectedAt ? new Date(device.lastConnectedAt).toLocaleString() : "never",
			]),
		);
	}
	if (view.messages.length) process.stdout.write(`\nLast texts:\n${view.messages.map(({ deviceName, text }) => `  ${deviceName}: ${text.replaceAll("\n", " ")}`).join("\n")}\n`);
}

function askHidden(question: string): Promise<string> {
	process.stderr.write(question);
	const reader = createInterface({ input: process.stdin, output: undefined, terminal: true });
	return new Promise((resolve) => {
		reader.once("line", (line) => {
			reader.close();
			process.stderr.write("\n");
			resolve(line.trim());
		});
		reader.once("SIGINT", () => process.exit(130));
	});
}
