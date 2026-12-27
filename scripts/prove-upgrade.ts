// Reads two real moments from the public archive node and shows that a Bittensor upgrade
// changed what an existing Staking permission allows. Read-only. Run: npm run prove
import { Chain } from "../src/core/chain.ts";
import { NETWORKS } from "../src/core/networks.ts";
import { readFilters, ruleFor, toLines } from "../src/core/powers.ts";
import { connectToAny } from "../src/core/rpc.ts";

const ARCHIVE = ["wss://archive.chain.opentensor.ai:443", "wss://bittensor-finney.api.onfinality.io/public-ws"];
const SOURCE = "https://github.com/RaoFoundation/subtensor/commit/";
const STORY = [
  { title: "Runtime 509 adds a call to Staking", block: 9_750_433, commit: "34915976f9ea052687c3560dbd269a2fd27f7d65" },
  { title: "Runtime 601 takes it away again", block: 9_773_892, commit: "96f98a8f9ea374736819c64d3388ebbdc3282b19" },
];

const rpc = await connectToAny(ARCHIVE);
try {
  const stakingAt = async (block: number) => {
    const chain = await Chain.open(rpc, String(await rpc.request("chain_getBlockHash", [block])));
    if (chain.genesisHash !== NETWORKS.finney.genesisHash) throw new Error("this node is not on the Bittensor main network");
    const time = new Date(Number(await chain.getOne("Timestamp", "Now"))).toISOString();
    return { block, time, runtime: chain.runtimeVersion, hash: chain.blockHash, calls: toLines(readFilters(await chain.call("ProxyFilterRuntimeApi", "get_proxy_filters", undefined)).get("Staking")!) };
  };
  for (const { title, block, commit } of STORY) {
    const before = await stakingAt(block - 1);
    const after = await stakingAt(block);
    console.log(`\n${title}`);
    for (const x of [before, after]) console.log(`  block ${x.block}, ${x.time}, runtime ${x.runtime}: Staking allows ${x.calls.length} calls\n    ${x.hash}`);
    const line = (mark: string, call: string) => console.log(`  ${mark} ${call}  (${ruleFor(call)?.label ?? "no plain words"})`);
    after.calls.filter((c) => !before.calls.includes(c)).forEach((c) => line("+", c));
    before.calls.filter((c) => !after.calls.includes(c)).forEach((c) => line("-", c));
    console.log(`  Source change: ${SOURCE}${commit}`);
    if (process.argv.includes("--full")) console.log(`  Before:\n    ${before.calls.join("\n    ")}\n  After:\n    ${after.calls.join("\n    ")}`);
  }
} finally {
  rpc.close();
}
