// Shows the change check without a network or a real wallet, using the test chain.
// Run: npm run demo
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { address, clock, FakeChain, WALLET } from "../test/fake-chain.ts";

const [helper, stranger] = [address(2), address(3)];
const dir = await mkdtemp(join(tmpdir(), "tao-permission-check-demo-"));
const file = join(dir, "wallet-permissions.json");

async function step(title: string, chain: FakeChain, ...argv: string[]) {
  console.log(`\n=== ${title}\n`);
  const out = (text: string) => console.log(text.replace(file, "wallet-permissions.json"));
  const code = await run([...argv, "--file", file, "--mask"], { out, err: out, now: clock, connect: async () => chain });
  console.log(`\nExit code ${code}`);
}
const before = () => new FakeChain().grants([helper, "Staking"]);

// The Staking call lists that Bittensor really had just before and just after runtime 509.
const history = JSON.parse(await readFile(new URL("../test/data/staking-history.json", import.meta.url), "utf8")) as {
  runtimes: { runtime: number; firstBlock: number; staking: string[] }[];
};
const real = (runtime: number, block?: number) => {
  const r = history.runtimes.find((x) => x.runtime === runtime)!;
  const chain = before().rules("Staking", r.staking);
  return Object.assign(chain, { runtime, block: block ?? r.firstBlock });
};

console.log("The wallet is invented. The call lists in steps 1 and 2 are real: Bittensor mainnet, December 2026.");
console.log("To read them from the chain yourself, run: npm run prove");
try {
  await step("1. You approve a delegate that can trade your stake, and save that", real(508, 9_750_432), "save", WALLET);
  await step("2. Bittensor upgrades to runtime 509. You sign nothing, but Staking can now also buy stake and lock it", real(509), "check");
  await step("3. Without an upgrade, the check passes", real(508, 9_750_432), "check");
  await step("Now saved again, on the current runtime", before(), "save", WALLET);
  await step("4. Someone adds a NonTransfer delegate", before().grants([helper, "Staking"], [stranger, "NonTransfer"]), "check");
  const silent = before();
  silent.failWhen = (label) => (label === "Proxy.Proxies" ? "the node did not answer" : null);
  await step("5. The node fails, so nothing is claimed", silent, "check");
} finally {
  await rm(dir, { recursive: true });
}
