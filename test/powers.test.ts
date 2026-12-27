import assert from "node:assert/strict";
import { test } from "node:test";
import { address, FakeChain, read, value } from "./fake-chain.ts";
import { Chain } from "../src/core/chain.ts";
import { describe, meaningOf, powersOf as powersFrom, readFilters, ruleFor, RULES, through } from "../src/core/powers.ts";

const A = address(2);

async function powersOf(type: string, delay = 0) {
  const r = await read(new FakeChain().grants([A, type, delay]));
  return value(value(r.delegates)[0]!.permissions);
}
const ids = async (type: string) => (await powersOf(type)).powers.map((p) => p.id);

test("Any can take everything and move the wallet", async () => {
  const has = await ids("Any");
  for (const p of ["send-tao", "send-stake", "move-wallet", "burn-stake", "manage-all-delegates", "lend"]) assert.ok(has.includes(p), p);
});

test("NonTransfer cannot send, but can burn stake and spend TAO", async () => {
  const has = await ids("NonTransfer");
  for (const p of ["burn-stake", "create-subnet", "register-miner", "register-root", "pay-commitment", "manage-delegates", "trade-stake"]) assert.ok(has.includes(p), p);
  for (const p of ["send-tao", "send-stake", "move-wallet", "run-evm", "crowdloan", "use-sudo", "use-multisig"]) assert.ok(!has.includes(p), p);
});

test("Staking can only trade stake, lock it as collateral and claim rewards", async () => {
  assert.deepEqual(await ids("Staking"), ["trade-stake", "lock-collateral", "claim-root", "send-encrypted"]);
});

test("NonCritical can burn free TAO and turn it into gamma credits", async () => {
  const has = await ids("NonCritical");
  for (const p of ["burn-tao", "buy-gamma", "assign-gamma"]) assert.ok(has.includes(p), p);
});

test("only Any reaches calls that leave the wallet's own rules behind", async () => {
  const any = await ids("Any");
  for (const p of ["run-evm", "crowdloan", "use-multisig", "use-sudo", "share-weights"]) assert.ok(any.includes(p), p);
});

test("every call this tool names exists on the chain", async () => {
  // A misspelt name would silently hide a power. Any's list holds every call a delegate can make.
  const chain = await Chain.open(new FakeChain());
  const any = readFilters(await chain.call("ProxyFilterRuntimeApi", "get_proxy_filters", undefined)).get("Any")!;
  assert.deepEqual(RULES.flatMap((r) => r.calls).filter((c) => !any.has(c)), []);
});

test("SmallTransfer shows its limit for each call", async () => {
  const p = (await powersOf("SmallTransfer")).powers;
  assert.deepEqual(p.map((x) => [x.id, x.limit]), [["send-tao", "under 0.5 TAO per call"], ["send-stake", "under 0.5 alpha per call"], ["send-encrypted", undefined]]);
});

test("retired types have no power", async () => {
  for (const type of ["Senate", "Triumvirate", "Governance", "RootWeights", "GammaSpend"]) {
    assert.deepEqual(await powersOf(type).then((p) => [p.powers, p.callCount]), [[], 0], type);
  }
});

test("calls the proxy pallet refuses to restricted types are not counted, although the chain's list has them", async () => {
  // The chain lists Proxy.remove_proxies for NonTransfer, but do_proxy blocks it.
  assert.ok(!(await ids("NonTransfer")).includes("manage-all-delegates"));
});

test("powers come from the live rules, not from the type's name", async () => {
  const chain = new FakeChain().grants([A, "Staking"]).editFilters((rules) => {
    const calls = (name: string) => rules.find((r) => new TextDecoder().decode(r.name) === name).filter_mode.value;
    calls("Staking").push(calls("Transfer")[0]);
    return rules;
  });
  const r = await read(chain);
  assert.ok(value(value(r.delegates)[0]!.permissions).powers.some((p) => p.id === "send-tao"));
  assert.equal(r.findings[0]!.id, "can-send");
});

test("a type the chain does not describe is unknown, never harmless", async () => {
  const chain = new FakeChain().grants([A, "Staking"]).editFilters((rules) => rules.filter((r) => new TextDecoder().decode(r.name) !== "Staking"));
  const r = await read(chain);
  const p = value(r.delegates)[0]!.permissions;
  assert.ok(!p.ok && /unknown permission type "Staking"/.test(p.reason));
  assert.deepEqual([r.findings[0]!.id, r.findings[0]!.level], ["unknown-power", "warning"]);
  assert.equal(r.couldNotCheck.length, 1);
});

test("a rule in a form this tool does not know is unknown", async () => {
  const chain = new FakeChain().grants([A, "Staking"]).editFilters((rules) =>
    rules.map((r) => (new TextDecoder().decode(r.name) === "Staking" ? { ...r, filter_mode: { type: "AllowAll", value: undefined } } : r)));
  assert.equal(value((await read(chain)).delegates)[0]!.permissions.ok, false);
});

test("one unlimited call makes a power unlimited", () => {
  const p = describe(new Map([["Balances.transfer_all", null], ["Balances.transfer_keep_alive", "under 1 TAO per call"]]));
  assert.equal(p.powers[0]!.limit, undefined);
});

test("only a list that covers everything is full control", async () => {
  assert.equal((await powersOf("Any")).fullControl, true);
  for (const type of ["NonCritical", "NonTransfer", "Staking", "Senate"]) assert.equal((await powersOf(type)).fullControl, false, type);
  // Judged from the live list: another type that gets every call is full control too, and Any without the wallet swap is not.
  const chain = await Chain.open(new FakeChain());
  const any = readFilters(await chain.call("ProxyFilterRuntimeApi", "get_proxy_filters", undefined)).get("Any")!;
  assert.equal(describe(new Map(any), any).fullControl, true);
  const less = new Map([...any].filter(([c]) => c !== "SubtensorModule.swap_coldkey"));
  assert.equal(describe(less, less).fullControl, false);
});

test("a pallet rule covers calls that a later upgrade adds to it", () => {
  assert.equal(ruleFor("AdminUtils.sudo_set_something_new")!.id, "subnet-settings");
  assert.equal(ruleFor("SubtensorModule.something_new"), undefined);
});

test("a special form names the one call it allows", async () => {
  assert.equal((await powersOf("SudoUncheckedSetCode")).powers.find((p) => p.id === "use-sudo")!.limit, "only to run System.set_code");
});

test("acting through a delegate needs both permissions, and keeps every limit", () => {
  const inner = new Map([["x.send", "under 1 TAO per call"], ["x.burn", null]]);
  assert.equal(through(new Map([["x.send", null]]), inner), null, "without Proxy.proxy nothing passes");
  assert.deepEqual(through(new Map([["Proxy.proxy", null], ["x.send", null]]), inner), new Map([["x.send", "under 1 TAO per call"]]));
});

test("a call is described by what it does itself, not by the other calls of its power", () => {
  const label = (...calls: string[]) => powersFrom(new Map(calls.map((c) => [`SubtensorModule.${c}`, null]))).map((p) => p.label);
  const [lock, buyAndLock] = ["Lock stake so it cannot be freely sold, or change such a lock", "Spend TAO on new stake and lock it, so it cannot be freely sold"];
  assert.equal(meaningOf("SubtensorModule.add_stake_and_lock"), buyAndLock);
  assert.deepEqual(label("add_stake_and_lock"), [buyAndLock]);
  assert.deepEqual(label("lock_stake"), [lock]);
  assert.deepEqual(label("add_stake_and_lock", "lock_stake"), [`${lock}; spend TAO on new stake and lock it, so it cannot be freely sold`]);
  assert.deepEqual(label("add_stake_burn"), ["Spend TAO on new stake and burn it for good"]);
  assert.equal(meaningOf("SubtensorModule.something_new"), null);
});

test("words of its own are only given to calls that the rule lists", () => {
  for (const r of RULES) for (const call of Object.keys(r.exact ?? {})) assert.ok(r.calls.includes(call), call);
});
