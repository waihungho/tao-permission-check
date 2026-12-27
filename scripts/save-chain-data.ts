// Saves the public chain description and permission rules used by the tests.
// It holds no wallet data. Run: node scripts/save-chain-data.ts
import { writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { NETWORKS } from "../src/core/networks.ts";
import { connectToAny } from "../src/core/rpc.ts";

const rpc = await connectToAny(NETWORKS.finney.nodes);
const block = await rpc.request("chain_getFinalizedHead", []);
const { specVersion } = (await rpc.request("state_getRuntimeVersion", [block])) as { specVersion: number };
const [metadata, filters] = await Promise.all([
  rpc.request("state_call", ["Metadata_metadata_at_version", "0x0f000000", block]),
  rpc.request("state_call", ["ProxyFilterRuntimeApi_get_proxy_filters", "0x00", block]),
]);
rpc.close();
await writeFile("test/data/runtime.json.gz", gzipSync(JSON.stringify({ specVersion, block, metadata, filters }), { level: 9 }));
console.log(`Saved runtime ${specVersion} at block ${String(block)}`);
