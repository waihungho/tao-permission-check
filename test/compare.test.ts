import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compare, parseSaved, save, SavedFileError } from "../src/core/compare.ts";
import { NETWORKS } from "../src/core/networks.ts";
import { fromLines, toLines } from "../src/core/powers.ts";
import { comparisonText } from "../src/core/text.ts";
import { address, FakeChain, hash, NOW, read, TIME, WALLET } from "./fake-chain.ts";

const history = JSON.parse(readFileSync(new URL("data/staking-history.json", import.meta.url), "utf8")) as { runtimes: { runtime: number; staking: string[] }[] };
const [A, B, H] = [2, 3, 11].map(address) as [string, string, string];
const S = "SubtensorModule";
const base = () => new FakeChain().grants([A, "Staking"]).set(S, "OwnedHotkeys", [WALLET], [H]);

/** Saves one chain, then compares it with another. */
async function between(before: FakeChain, after: FakeChain) {
  const saved = parseSaved(JSON.stringify(save(await read(before))));
  return compare(saved, await read(after));
}

test("nothing changed", async () => {
  const c = await between(base(), base());
  assert.deepEqual([c.result, c.changes, c.notices], ["unchanged", [], []]);
});

test("balances and stake do not matter", async () => {
  assert.equal((await between(base(), base().account(WALLET, 99).stakes({ netuid: 1, hotkey: H, stake: 5n }))).result, "unchanged");
});

const changes: [name: string, after: FakeChain, kind: string, about: RegExp][] = [
  ["a new delegate", base().grants([A, "Staking"], [B, "Any"]), "added", /as Any/],
  ["a removed delegate", base().grants(), "removed", /as Staking/],
  ["a different type", base().grants([A, "Transfer"]), "added", /as Transfer/],
  ["a different delay", base().grants([A, "Staking", 10]), "added", /delay 10/],
  ["fees now paid by the wallet", base().set("Proxy", "RealPaysFeeConsentV1", [WALLET, A], undefined), "changed", /as Staking/],
  ["a new order", base().orders({ id: 5, expiry: TIME + 1 }), "added", /limit order/],
  ["a wallet swap", base().set(S, "ColdkeySwapAnnouncements", [WALLET], [NOW, hash(1)]), "added", /new key/],
  ["a new hotkey", base().set(S, "OwnedHotkeys", [WALLET], [H, B]), "added", /hotkey/],
  ["a new child hotkey", base().set(S, "ChildKeys", [H, 1], [[1n, B]]), "added", /child hotkey/],
  ["a child hotkey on the way", base().set(S, "PendingChildKeys", [1, H], [[], BigInt(NOW)]), "added", /child hotkey change/],
  ["auto-stake", base().set(S, "AutoStakeDestination", [WALLET, 1], H), "added", /auto-stake/],
];
for (const [name, after, kind, about] of changes) {
  test(`fails on ${name}`, async () => {
    const c = await between(base(), after);
    assert.equal(c.result, "changed");
    assert.ok(c.changes.some((x) => x.kind === kind && about.test(x.about)), JSON.stringify(c.changes));
  });
}

test("fails on a new delegate of a delegate", async () => {
  const start = () => new FakeChain().grants([A, "Any"]);
  const c = await between(start(), start().grantsFor(A, [B, "Any"]));
  assert.match(c.changes[0]!.about, /may act through/);
});

test("fails on a new announcement, but not on one that can never run", async () => {
  const start = () => new FakeChain().grants([A, "Transfer", 100]);
  assert.equal((await between(start(), start().announce(A, { height: NOW }))).result, "changed");
  assert.equal((await between(start(), start().announce(A, { height: 5 }))).result, "unchanged");
});

test("a finished announcement or order is a notice, not a failure", async () => {
  const start = () => new FakeChain().grants([A, "Transfer", 100]);
  const c = await between(start().announce(A, { height: NOW }).orders({ id: 5, expiry: TIME + 1 }), start());
  assert.deepEqual([c.result, c.notices.length], ["unchanged", 2]);
});

test("a chain upgrade that adds a power names the calls, the holders and what was approved", async () => {
  const c = await between(base(), base().allow("Staking", "Balances.transfer_all", "SubtensorModule.burn_alpha"));
  assert.deepEqual([c.result, c.changes], ["changed", []]);
  const [x] = c.ruleChanges;
  assert.equal(x!.permission, "Staking");
  assert.match(x!.heldBy.join(), new RegExp(`^${A} may act as Staking`));
  assert.ok(x!.approved.includes("Add, remove and move stake, also in validator baskets"));
  assert.deepEqual(x!.added.map((y) => [y.call, y.meaning, y.kind]), [
    ["Balances.transfer_all", "Send TAO to anyone", "send"],
    ["SubtensorModule.burn_alpha", "Burn or recycle stake for good", "destroy"],
  ]);
  assert.deepEqual(x!.newPowers, ["Send TAO to anyone", "Burn or recycle stake for good"]);
});

test("a call that this tool cannot name also fails, because its power is unknown", async () => {
  const c = await between(base(), base().allow("Staking", "SubtensorModule.brand_new_call"));
  assert.equal(c.result, "changed");
  assert.deepEqual(c.ruleChanges[0]!.added, [{ call: "SubtensorModule.brand_new_call", meaning: null, kind: "unknown" }]);
  assert.deepEqual(c.ruleChanges[0]!.newPowers, []);
  assert.match(comparisonText(c), /\+ SubtensorModule\.brand_new_call +This tool has no plain words/);
});

test("a call within a power the delegate already has is shown, but does not fail", async () => {
  for (const [after, sign] of [[base().forbid("Staking", "SubtensorModule.add_stake"), "-"], [base().allow("Staking", "SubtensorModule.swap_basket").forbid("Staking", "SubtensorModule.redeem_basket"), "+"]] as const) {
    const c = await between(base(), after);
    if (sign === "-") {
      assert.deepEqual([c.result, c.ruleChanges[0]!.matters, c.ruleChanges[0]!.removed.map((y) => y.call)], ["unchanged", false, ["SubtensorModule.add_stake"]]);
      assert.match(comparisonText(c), /No permission gained or lost a power[\s\S]*can no longer make these calls[\s\S]*does not fail the check/);
    } else assert.equal(c.result, "changed", "trading a basket is a different power");
  }
});

test("a call with words of its own still belongs to its power, so it does not fail where that power was already held", async () => {
  const c = await between(base().allow("Staking", "SubtensorModule.lock_stake"), base().allow("Staking", "SubtensorModule.lock_stake", "SubtensorModule.add_stake_and_lock"));
  assert.deepEqual([c.result, c.ruleChanges[0]!.newPowers], ["unchanged", []]);
  assert.deepEqual(c.ruleChanges[0]!.added.map((x) => x.meaning), ["Spend TAO on new stake and lock it, so it cannot be freely sold"]);
});

test("a power that the chain takes away fails, and says so", async () => {
  const c = await between(base(), base().forbid("Staking", "SubtensorModule.claim_root", "SubtensorModule.claim_root_with_hotkey"));
  assert.deepEqual([c.result, c.ruleChanges[0]!.newPowers, c.ruleChanges[0]!.lostPowers], ["changed", [], ["Claim root rewards"]]);
});

test("a limit that the chain lifts is a new power", async () => {
  const start = () => new FakeChain().grants([A, "SmallTransfer"]);
  const c = await between(start(), start().forbid("SmallTransfer", "Balances.transfer_keep_alive").allow("SmallTransfer", "Balances.transfer_keep_alive"));
  assert.deepEqual(c.ruleChanges[0]!.removed[0], { call: "Balances.transfer_keep_alive", limit: "under 0.5 TAO per call", meaning: "Send TAO to anyone", kind: "send" });
  assert.deepEqual([c.ruleChanges[0]!.newPowers, c.ruleChanges[0]!.lostPowers], [["Send TAO to anyone"], []]);
});

test("real case: runtime 509 let Staking buy stake and lock it, and runtime 601 took that away again", async () => {
  const at = (n: number) => new FakeChain().grants([A, "Staking"]).rules("Staking", history.runtimes.find((r) => r.runtime === n)!.staking);
  const up = await between(at(508), at(509));
  assert.deepEqual([up.result, up.ruleChanges[0]!.added.map((c) => c.call), up.ruleChanges[0]!.newPowers], ["changed", ["SubtensorModule.add_stake_and_lock"], ["Spend TAO on new stake and lock it, so it cannot be freely sold"]]);
  const down = await between(at(600), at(601));
  assert.deepEqual([down.result, down.ruleChanges[0]!.lostPowers], ["changed", ["Spend TAO on new stake and lock it, so it cannot be freely sold"]]);
  assert.equal((await between(at(601), at(602))).result, "unchanged", "redeem_basket is one more way to trade stake");
});

test("a new call under full control is reported, but does not fail", async () => {
  const start = () => new FakeChain().grants([A, "Any"]).grantsFor(A, [B, "Any"]);
  const c = await between(start(), start().allow("Any", "SubtensorModule.brand_new_call"));
  assert.equal(c.result, "unchanged");
  assert.deepEqual(c.ruleChanges.map((x) => [x.permission, x.fullControl, x.added.length]), [["Any", true, 1], ["Any, then Any", true, 1]]);
  const less = await between(start(), start().forbid("Any", "SubtensorModule.swap_coldkey"));
  assert.equal(less.result, "changed", "a type that stops being full control is a real change");
});

test("a rule change reaches someone who acts through a delegate, but only within both permissions", async () => {
  const start = () => new FakeChain().grants([A, "NonTransfer"]).grantsFor(A, [B, "Any"]);
  const c = await between(start(), start().allow("NonTransfer", "Balances.transfer_all"));
  assert.deepEqual(c.ruleChanges.map((x) => [x.permission, x.added.map((y) => y.call)]), [["NonTransfer", ["Balances.transfer_all"]], ["Any, then NonTransfer", ["Balances.transfer_all"]]]);
});

test("a rule change on a type the wallet does not use is ignored", async () => {
  assert.equal((await between(base(), base().allow("Weights", "Balances.transfer_all"))).result, "unchanged");
});

test("the saved file holds each call on its own line", async () => {
  const saved = save(await read(new FakeChain().grants([A, "SmallTransfer"])));
  assert.equal(saved.version, 2);
  assert.ok(saved.callLists["SmallTransfer"]!.includes("Balances.transfer_keep_alive (under 0.5 TAO per call)"));
  assert.deepEqual(toLines(fromLines(saved.callLists["SmallTransfer"]!)), saved.callLists["SmallTransfer"]);
});

test("older and newer files get their own message", async () => {
  const good = save(await read(base()));
  assert.throws(() => parseSaved(JSON.stringify({ ...good, version: 1, callLists: { Staking: "ab12" } })), /early version.*does not hold the list/);
  assert.throws(() => parseSaved(JSON.stringify({ ...good, version: 3 })), /newer version.*Update the tool/);
});

test("a saved delegate without its call list cannot be called unchanged", async () => {
  const c = compare({ ...save(await read(base())), callLists: {} }, await read(base()));
  assert.equal(c.result, "incomplete");
  assert.match(c.couldNotCheck.join(), /does not list them/);
});

test("a failed read makes the check incomplete, never unchanged or removed", async () => {
  for (const label of ["Proxy.Proxies", "ProxyFilterRuntimeApi_get_proxy_filters", "SubtensorModule.OwnedHotkeys", "LimitOrders.ApprovedOrders"]) {
    const after = base();
    after.failWhen = (l) => (l === label ? "node trouble" : null);
    const c = await between(base(), after);
    assert.deepEqual([c.result, c.changes], ["incomplete", []], label);
    assert.ok(c.couldNotCheck.length, label);
  }
});

test("a real change is still reported when something else could not be read", async () => {
  const after = base().grants([A, "Staking"], [B, "Any"]);
  after.failWhen = (l) => (l === "LimitOrders.ApprovedOrders" ? "node trouble" : null);
  const c = await between(base(), after);
  assert.equal(c.result, "changed");
  assert.equal(c.couldNotCheck.length, 1);
});

test("a new power is reported even when who pays the fees could not be read", async () => {
  const after = base().allow("Staking", "Balances.transfer_all");
  after.failWhen = (l) => (l === "Proxy.RealPaysFeeConsentV1" ? "node trouble" : null);
  const c = await between(base(), after);
  assert.deepEqual([c.result, c.ruleChanges.length, c.couldNotCheck.length], ["changed", 1, 1]);
});

test("a node that is behind the saved file cannot say that nothing changed", async () => {
  const behind = base();
  behind.block = NOW - 1;
  const c = await between(base(), behind);
  assert.equal(c.result, "incomplete");
  assert.match(c.couldNotCheck.join(), /older than the saved file/);
});

test("a failed stake read does not affect the check", async () => {
  const after = base();
  after.failWhen = (l) => (l.startsWith("StakeInfo") ? "node trouble" : null);
  assert.equal((await between(base(), after)).result, "unchanged");
});

test("an incomplete result cannot be saved", async () => {
  const chain = base();
  chain.failWhen = (l) => (l === "Proxy.Proxies" ? "node trouble" : null);
  const r = await read(chain);
  assert.throws(() => save(r), SavedFileError);
});

test("refuses a file for another address or network", async () => {
  const saved = save(await read(base()));
  const r = await read(base());
  assert.throws(() => compare({ ...saved, address: B }, r), /different address/);
  assert.throws(() => compare({ ...saved, network: { name: "test", genesisHash: NETWORKS.test.genesisHash } }, r), /network test/);
});

test("refuses a file that is damaged or not ours", async () => {
  const good = save(await read(base()));
  for (const text of ["{", "null", "[]", "{}", JSON.stringify({ ...good, version: "x" }), JSON.stringify({ ...good, permissions: { a: 1 } }), JSON.stringify({ ...good, address: undefined }), JSON.stringify({ ...good, callLists: null }), JSON.stringify({ ...good, callLists: { Staking: "x" } })]) {
    assert.throws(() => parseSaved(text), SavedFileError, text.slice(0, 40));
  }
});

test("an unknown kind of saved line counts as removed", async () => {
  const saved = save(await read(base()));
  saved.permissions["other/x"] = { about: "something else", detail: "x" };
  assert.equal(compare(saved, await read(base())).result, "changed");
});
