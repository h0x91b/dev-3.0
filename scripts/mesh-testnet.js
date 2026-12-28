// A private DHT on the loopback interface, for scripts/smoke-mesh.ts. Run by Bare; ends with its stdin.
const testnet = require("hyperdht/testnet");
const fs = require("bare-fs");
const Pipe = require("bare-pipe");

testnet(3).then(({ bootstrap }) => fs.writeSync(1, `${JSON.stringify(bootstrap)}\n`));
new Pipe(0).on("data", () => {}).on("end", () => Bare.exit(0));
