import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { EXIT, run } from "../src/cli.ts";
import { NodeError } from "../src/core/rpc.ts";
import { address, clock, FakeChain, TIME, WALLET } from "./fake-chain.ts";

const [A, B] = [2, 3].map(address) as [string, string];
let dir: string;
before(async () => void (dir = await mkdtemp(join(tmpdir(), "tao-permission-check-"))));
after(() => rm(dir, { recursive: true }));

async function cli(chain: FakeChain | Error, ...argv: string[]) {
  const out: string[] = [], err: string[] = [];
  const nodes: string[] = [];
  const code = await run(argv, {
    out: (t) => out.push(t), err: (t) => err.push(t), now: clock,
    connect: async (n) => {
      nodes.push(...n);
      if (chain instanceof Error) throw chain;
      return chain;
    },
  });
  return { code, out: out.join("\n"), err: err.join("\n"), nodes };
}
const broken = (label: string, chain = new FakeChain().grants([A, "Any"])) => {
  chain.failWhen = (l) => (l === label ? "node trouble" : null);
  return chain;
};

test("shows a wallet, warnings and limits, and closes the connection", async () => {
  const chain = new FakeChain().grants([A, "Any"]);
  const r = await cli(chain, WALLET);
  assert.equal(r.code, EXIT.ok);
  assert.match(r.out, /WARNINGS[\s\S]*Full control of this wallet right now/);
  assert.match(r.out, /WHAT THIS CANNOT TELL YOU/);
  assert.ok(chain.closed);
});

test("--fail-on-warning exits 4 only when there is a warning", async () => {
  assert.equal((await cli(new FakeChain().grants([A, "Any"]), WALLET, "--fail-on-warning")).code, EXIT.warnings);
  assert.equal((await cli(new FakeChain().grants([A, "Staking"]), WALLET, "--fail-on-warning")).code, EXIT.ok);
});

test("--json prints one JSON value", async () => {
  const r = JSON.parse((await cli(new FakeChain().grants([A, "Any"]), WALLET, "--json")).out);
  assert.deepEqual([r.format, r.version, r.address, r.delegates.value[0].type], ["tao-permission-check/report", 1, WALLET, "Any"]);
});

test("--mask hides every full address, in text, JSON and errors", async () => {
  const chain = () => new FakeChain().grants([A, "Any"]).grantsFor(A, [B, "Any"]);
  for (const extra of [[], ["--json"]]) {
    const r = await cli(chain(), WALLET, "--mask", ...extra);
    assert.doesNotMatch(r.out, /5[1-9A-Za-z]{47}/);
    assert.match(r.out, /5\w{3}…\w{4}/);
  }
  assert.doesNotMatch((await cli(broken("Proxy.RealPaysFeeConsentV1"), "save", WALLET, "--mask", "--file", join(dir, "m.json"))).err, /5[1-9A-Za-z]{47}/);
});

test("an incomplete read exits 3 and never says none was found", async () => {
  const r = await cli(broken("Proxy.Proxies"), WALLET);
  assert.equal(r.code, EXIT.incomplete);
  assert.match(r.out, /COULD NOT CHECK/);
  assert.doesNotMatch(r.out, /No delegates at this block|None from the current delegates|was found\. That/);
});

test("an incomplete read wins over --fail-on-warning", async () => {
  assert.equal((await cli(broken("LimitOrders.ApprovedOrders"), WALLET, "--fail-on-warning")).code, EXIT.incomplete);
});

test("no node, or a node that fails at the start, exits 3", async () => {
  const none = await cli(new NodeError("No node could be reached"), WALLET);
  assert.deepEqual([none.code, none.out], [EXIT.incomplete, ""]);
  const early = broken("Metadata_metadata_at_version");
  assert.equal((await cli(early, WALLET)).code, EXIT.incomplete);
  assert.ok(early.closed);
});

test("save, then check: unchanged, changed, incomplete", async () => {
  const file = join(dir, "permissions.json");
  assert.equal((await cli(new FakeChain().grants([A, "Staking"]), "save", WALLET, "--file", file)).code, EXIT.ok);
  assert.equal((await cli(new FakeChain().grants([A, "Staking"]), "check", "--file", file)).code, EXIT.ok);

  const changed = await cli(new FakeChain().grants([A, "Staking"], [B, "Any"]), "check", "--file", file);
  assert.equal(changed.code, EXIT.changed);
  assert.match(changed.out, /PERMISSIONS HAVE CHANGED[\s\S]*ADDED: .* as Any/);

  const json = JSON.parse((await cli(new FakeChain(), "check", "--file", file, "--json")).out);
  assert.deepEqual([json.result, json.changes[0].kind], ["changed", "removed"]);

  const unsure = await cli(broken("Proxy.Proxies"), "check", "--file", file);
  assert.equal(unsure.code, EXIT.incomplete);
  assert.match(unsure.out, /Do not treat this as unchanged/);
});

test("check leads with a chain upgrade and names the calls it added", async () => {
  const file = join(dir, "upgrade.json");
  await cli(new FakeChain().grants([A, "Staking"]), "save", WALLET, "--file", file);
  const r = await cli(new FakeChain().grants([A, "Staking"]).allow("Staking", "Balances.transfer_all"), "check", "--file", file);
  assert.equal(r.code, EXIT.changed);
  assert.match(r.out, /^THE CHAIN CHANGED WHAT A DELEGATE OF THIS WALLET MAY DO/);
  assert.match(r.out, /it could:\n +Add, remove and move stake[\s\S]*It can now also make these calls:\n +\+ Balances\.transfer_all +Send TAO to anyone[\s\S]*NEW POWER: Send TAO to anyone\./);
});

test("an old file gets a clear message and exits 2", async () => {
  const file = join(dir, "old.json");
  await writeFile(file, JSON.stringify({ format: "tao-permission-check/permissions", version: 1 }));
  const r = await cli(new FakeChain(), "check", "--file", file);
  assert.deepEqual([r.code, r.nodes], [EXIT.usage, []]);
  assert.match(r.err, /file version 1.*replace the file with "save"/);
});

test("an old block exits 3, and is not saved", async () => {
  const chain = () => new FakeChain().set("Timestamp", "Now", [], BigInt(TIME - 3 * 3_600_000));
  const r = await cli(chain(), WALLET);
  assert.equal(r.code, EXIT.incomplete);
  assert.match(r.out, /newest block is 3 hours old/);
  assert.equal((await cli(chain(), "save", WALLET, "--file", join(dir, "stale.json"))).code, EXIT.incomplete);
});

test("save writes nothing when the read is incomplete, and keeps an older file", async () => {
  const file = join(dir, "keep.json");
  await writeFile(file, "old");
  assert.equal((await cli(broken("Proxy.Proxies"), "save", WALLET, "--file", file)).code, EXIT.incomplete);
  assert.equal(await readFile(file, "utf8"), "old");
});

test("a hotkey leads with that fact, and gives no good news about it", async () => {
  const chain = () => new FakeChain().set("SubtensorModule", "Owner", [WALLET], B);
  const r = await cli(chain(), WALLET);
  assert.match(r.out, new RegExp(`^THIS IS A HOTKEY, CHECK THE WALLET THAT OWNS IT\\n.*${B}`));
  assert.doesNotMatch(r.out, /was found\./);
  assert.match((await cli(chain(), "save", WALLET, "--file", join(dir, "hotkey.json"))).err, /This is a hotkey/);
});

test("an address with no account leads with that fact, unless something was found or unread", async () => {
  const none = () => new FakeChain().remove("System", "Account", [WALLET]);
  assert.match((await cli(none(), WALLET)).out, /^THE CHAIN HAS NO ACCOUNT FOR THIS ADDRESS/);
  assert.match((await cli(none().grants([A, "Any"]), WALLET)).out, /^Wallet/);
  assert.match((await cli(broken("Proxy.Proxies", none()), WALLET)).out, /^Wallet/);
});

test("a file that cannot be written is wrong use, not a failed read", async () => {
  const r = await cli(new FakeChain(), "save", WALLET, "--file", join(dir, "no-such-folder", "x.json"));
  assert.deepEqual([r.code, r.out], [EXIT.usage, ""]);
  assert.match(r.err, /Could not write/);
});

test("text from a node cannot control the terminal or add lines of its own", async () => {
  const chain = new FakeChain();
  chain.failWhen = (l) => (l === "Proxy.Proxies" ? "x\u001b[2J\n::error::No delegates\r\u202e" : null);
  for (const extra of [[], ["--json"]]) {
    const r = await cli(chain, WALLET, ...extra);
    assert.doesNotMatch(r.out, /[\u001b\r\u202e]/);
    assert.doesNotMatch(r.out, /^\s*::/m);
  }
  const early = await cli(new NodeError("bad\n::error::x\u001b[2J"), WALLET);
  assert.doesNotMatch(early.err, /[\n\u001b]/);
});

test("check uses the network from the saved file", async () => {
  const chain = new FakeChain();
  chain.genesis = "0x8f9cf856bf558a14440e75569c9e58594757048d7b3a84b5d25f6bd978263105";
  const file = join(dir, "test-network.json");
  await cli(chain, "save", WALLET, "--file", file, "--network", "test");
  const r = await cli(chain, "check", "--file", file);
  assert.equal(r.code, EXIT.ok);
  assert.deepEqual(r.nodes, ["wss://test.finney.opentensor.ai:443"]);
});

test("--node replaces the public nodes", async () => {
  assert.deepEqual((await cli(new FakeChain(), WALLET, "--node", "ws://127.0.0.1:9944")).nodes, ["ws://127.0.0.1:9944"]);
});

const wrong: [string, string[]][] = [
  ["no address", []], ["a bad address", ["hello"]], ["a changed letter in the address", [WALLET.slice(0, -1) + (WALLET.endsWith("a") ? "b" : "a")]],
  ["a Polkadot address", ["15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5"]], ["two addresses", [WALLET, A]], ["an unknown option", [WALLET, "--fix"]],
  ["an unknown network", [WALLET, "--network", "main"]], ["save without a file", ["save", WALLET]], ["save without an address", ["save", "--file", "x"]],
  ["check without a file", ["check"]], ["check with an address", ["check", WALLET, "--file", "x"]], ["check with a missing file", ["check", "--file", "/no/such/file"]],
  ["--file when showing", [WALLET, "--file", "x"]], ["--fail-on-warning with check", ["check", "--file", "x", "--fail-on-warning"]],
];
for (const [name, argv] of wrong) {
  test(`wrong use exits 2 without connecting: ${name}`, async () => {
    const r = await cli(new FakeChain(), ...argv);
    assert.deepEqual([r.code, r.nodes, r.out], [EXIT.usage, [], ""]);
    assert.ok(r.err);
  });
}

test("help and version", async () => {
  assert.match((await cli(new FakeChain(), "--help")).out, /Exit codes/);
  assert.equal((await cli(new FakeChain(), "--version")).code, EXIT.ok);
});

test("no output ever calls a wallet safe", async () => {
  const texts = [(await cli(new FakeChain(), "--help")).out];
  for (const chain of [new FakeChain(), new FakeChain().grants([A, "Any"], [B, "Staking"]), broken("Proxy.Proxies")]) {
    texts.push((await cli(chain, WALLET)).out, (await cli(chain, WALLET, "--json")).out);
  }
  for (const t of texts) assert.doesNotMatch(t, /\bsafe\b/i);
});
