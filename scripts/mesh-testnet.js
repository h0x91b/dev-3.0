// A private DHT on the loopback interface, for scripts/smoke-mesh.ts. Run by Bare; ends with its stdin.
const testnet = require("hyperdht/testnet");
const Pipe = require("bare-pipe");

testnet(3).then(({ bootstrap }) => new Pipe(1).write(`${JSON.stringify(bootstrap)}\n`));
new Pipe(0).on("data", () => {}).on("end", () => Bare.exit(0));
