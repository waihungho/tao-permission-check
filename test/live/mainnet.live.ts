// Reads the real public nodes. Run with: npm run test:live
// The addresses are the first subnet's owner account, read from the chain itself.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkWallet, Chain, compare, connectToAny, NETWORKS, readWallet, save } from "../../src/core/index.ts";
import { readFilters, toLines } from "../../src/core/powers.ts";

for (const network of ["finney", "test"] as const) {
  test(`${network}: reads one real wallet completely`, { timeout: 60_000 }, async () => {
    const rpc = await connectToAny(NETWORKS[network].nodes);
    try {
      const chain = await Chain.open(rpc);
      assert.equal(chain.genesisHash, NETWORKS[network].genesisHash);
      const report = await readWallet(chain, String(await chain.getOne("SubtensorModule", "SubnetOwner", 1)));
      assert.deepEqual(report.couldNotCheck, []);
      assert.equal(compare(save(report), report).result, "unchanged");

      const rules = readFilters(await chain.call("ProxyFilterRuntimeApi", "get_proxy_filters", undefined));
      assert.ok(rules.get("Any")!.has("Balances.transfer_all"));
      assert.ok(!rules.get("Staking")!.has("Balances.transfer_all"));
      assert.ok(rules.get("NonTransfer")!.has("SubtensorModule.burn_alpha"), "the README's main example no longer holds");
    } finally {
      rpc.close();
    }
  });
}

test("the library entry point works", { timeout: 60_000 }, async () => {
  const r = await checkWallet("5C4hrfjw9DjXZTzV3MwzrrAr9P1MJhSrvWGWqi1eSuyUpnhM", { network: "test" });
  assert.equal(r.network.name, "test");
});

test("the saved Staking history is what the archive node says", { timeout: 60_000 }, async () => {
  const { runtimes } = JSON.parse(readFileSync(new URL("../data/staking-history.json", import.meta.url), "utf8")) as { runtimes: { runtime: number; firstBlock: number; blockHash: string; staking: string[] }[] };
  const rpc = await connectToAny(["wss://archive.chain.opentensor.ai:443"]);
  try {
    for (const r of runtimes.filter((x) => [508, 509, 601].includes(x.runtime))) {
      const hash = String(await rpc.request("chain_getBlockHash", [r.firstBlock]));
      assert.equal(hash, r.blockHash);
      const chain = await Chain.open(rpc, hash);
      assert.equal(chain.runtimeVersion, r.runtime);
      assert.deepEqual(toLines(readFilters(await chain.call("ProxyFilterRuntimeApi", "get_proxy_filters", undefined)).get("Staking")!), r.staking);
    }
  } finally {
    rpc.close();
  }
});
