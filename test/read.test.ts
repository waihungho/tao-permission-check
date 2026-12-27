import assert from "node:assert/strict";
import { test } from "node:test";
import { Chain } from "../src/core/chain.ts";
import { MAX_BLOCK_AGE_SECONDS, readWallet, units } from "../src/core/read.ts";
import { address, CUTOFF, FakeChain, hash, NOW, read, TIME, value, WALLET } from "./fake-chain.ts";

const [A, B, C, H1, H2, KID] = [2, 3, 4, 11, 12, 13].map(address) as [string, string, string, string, string, string];
const S = "SubtensorModule";
const FULL = 0xffff_ffff_ffff_ffffn;
const ids = (r: { findings: { id: string }[] }) => r.findings.map((f) => f.id);
const level = (r: { findings: { id: string; level: string }[] }, id: string) => r.findings.find((f) => f.id === id)?.level;

test("a wallet with nothing set has no findings and still shows the limits", async () => {
  const r = await read(new FakeChain());
  assert.deepEqual([r.findings, r.couldNotCheck, value(r.delegates), value(r.walletSwap)], [[], [], [], null]);
  assert.ok(r.limits.length >= 5);
});

test("every read uses the same finalized block", async () => {
  const chain = new FakeChain().grants([A, "Any"]).set(S, "OwnedHotkeys", [WALLET], [H1]);
  await read(chain);
  const fixed = chain.requests.filter((q) => !["chain_getFinalizedHead", "chain_getBlockHash"].includes(q.method));
  assert.ok(fixed.length > 10);
  for (const q of fixed) assert.equal(q.params.at(-1), hash(9), q.method);
});

test("a delegate that can send now is a warning; with a delay it is a note", async () => {
  assert.equal(level(await read(new FakeChain().grants([A, "Transfer"])), "can-send"), "warning");
  const delayed = await read(new FakeChain().grants([A, "Transfer", 7200]));
  assert.equal(level(delayed, "can-send"), "note");
  assert.match(delayed.findings[0]!.detail, /7200 blocks, about 24 hours/);
});

test("NonTransfer is a warning about destroying value", async () => {
  const r = await read(new FakeChain().grants([A, "NonTransfer"]));
  assert.equal(level(r, "can-destroy"), "warning");
  assert.match(r.findings[0]!.detail, /burn or recycle stake/);
});

test("Staking without a delay is a caution, apart from the warnings; with a delay it is a note", async () => {
  const r = await read(new FakeChain().grants([A, "Staking"]));
  assert.equal(level(r, "can-trade"), "caution");
  assert.match(r.findings[0]!.detail, /does not make it set a price limit.*one large trade.*lose most of the value/);
  assert.equal(level(await read(new FakeChain().grants([A, "Staking", 10])), "can-trade"), "note");
});

test("full control is said in those words, with and without a delay", async () => {
  const now = await read(new FakeChain().grants([A, "Any"]));
  assert.deepEqual([now.findings[0]!.id, now.findings[0]!.level, now.findings[0]!.title], ["full-control", "warning", "Full control of this wallet right now"]);
  const later = await read(new FakeChain().grants([A, "Any", 10]));
  assert.deepEqual([later.findings[0]!.level, later.findings[0]!.title], ["note", "Full control of this wallet after a delay"]);
});

test("an announcement by a delegate with several permissions shows every time, never only the latest", async () => {
  const chain = new FakeChain().grants([A, "Transfer", 100], [A, "Staking"], [A, "Any", 7200]).announce(A, { height: NOW });
  const r = await read(chain);
  const a = value(r.announcements)[0]!;
  assert.deepEqual([a.state, a.readyAt], ["ready", NOW]);
  assert.deepEqual(a.readyFor, [{ type: "Staking", readyAt: NOW }, { type: "Transfer", readyAt: NOW + 100 }, { type: "Any", readyAt: NOW + 7200 }]);
  assert.match(r.findings.find((f) => f.id === "announced-action")!.detail, new RegExp(`now if Staking allows it; from block ${NOW + 100}, .* if Transfer allows it; from block ${NOW + 7200}, .* if Any allows it`));
});

test("a block that is too old, or ahead of the clock, is not the present", async () => {
  const aged = async (seconds: number) => readWallet(await Chain.open(new FakeChain()), WALLET, () => TIME + seconds * 1000);
  for (const ok of [0, 60, MAX_BLOCK_AGE_SECONDS, -MAX_BLOCK_AGE_SECONDS]) assert.deepEqual((await aged(ok)).couldNotCheck, [], String(ok));
  assert.match((await aged(MAX_BLOCK_AGE_SECONDS + 1)).couldNotCheck.join(), /10 minutes old/);
  assert.match((await aged(3 * 86_400)).couldNotCheck.join(), /3 days old/);
  assert.match((await aged(-7200)).couldNotCheck.join(), /2 hours ahead of this computer's clock/);
});

test("a block without a readable time is not taken as fresh", async () => {
  const chain = new FakeChain();
  chain.failWhen = (l) => (l === "Timestamp.Now" ? "node trouble" : null);
  assert.match((await read(chain)).couldNotCheck.join(), /how old the node's newest block is/);
});

test("operating roles and powerless types are notes", async () => {
  assert.deepEqual(ids(await read(new FakeChain().grants([A, "Weights"], [B, "Senate"]))), ["can-operate", "no-known-power"]);
});

test("paying a delegate's fees is noted once for each delegate", async () => {
  const chain = new FakeChain().grants([A, "Staking"], [A, "Weights"]).set("Proxy", "RealPaysFeeConsentV1", [WALLET, A], undefined);
  const r = await read(chain);
  assert.deepEqual(value(r.delegates).map((d) => value(d.walletPaysFees)), [true, true]);
  assert.equal(ids(r).filter((i) => i === "pays-fees").length, 1);
  assert.match(r.findings.find((f) => f.id === "pays-fees")!.detail, /without a delay.*Announced actions are not covered/);
});

test("announcements: waiting, ready, expired, and by a delegate without a delay", async () => {
  const chain = new FakeChain().grants([A, "Transfer", 100], [B, "Staking"]);
  chain.announce(A, { height: NOW - 10, call: 21 }, { height: NOW - 100, call: 22 }, { height: CUTOFF - 1, call: 23 }, { height: CUTOFF, call: 24 }, { real: C, height: NOW, call: 25 });
  chain.announce(B, { height: NOW - 5, call: 26 });
  const r = await read(chain);
  assert.deepEqual(value(r.announcements).map((a) => [a.callHash, a.state, a.readyAt]), [
    [hash(21), "waiting", NOW + 90],
    [hash(22), "ready", NOW],
    [hash(23), "expired", null],
    [hash(24), "ready", CUTOFF + 100],
    [hash(26), "ready", NOW - 5],
  ]);
  assert.equal(ids(r).filter((i) => i === "announced-action").length, 4);
  assert.equal(level(r, "announced-action"), "warning");
  assert.equal(level(r, "dead-announcement"), "note");
});

test("without a cut-off on the chain, old announcements still count", async () => {
  const chain = new FakeChain().remove("Proxy", "AnnouncementValidFrom", []).grants([A, "Transfer", 100]).announce(A, { height: 5 });
  assert.equal(value((await read(chain)).announcements)[0]!.state, "ready");
});

test("standing orders: open, partly filled, finished and expired", async () => {
  const chain = new FakeChain().orders(
    { id: 31, expiry: TIME + 1000 }, { id: 32, expiry: TIME + 1000, status: { type: "PartiallyFilled", value: 5n } },
    { id: 33, expiry: TIME + 1000, status: { type: "Fulfilled" } }, { id: 34, expiry: TIME + 1000, status: { type: "Cancelled" } }, { id: 35, expiry: TIME - 1 },
  );
  const r = await read(chain);
  assert.deepEqual(value(r.standingOrders).map((o) => o.state), ["open", "partly-filled", "finished", "finished", "expired"]);
  assert.match(r.findings[0]!.title, /2 standing limit orders/);
});

test("wallet swap: waiting, ready, disputed and locked", async () => {
  const swap = (at: number) => new FakeChain().set(S, "ColdkeySwapAnnouncements", [WALLET], [at, hash(41)]);
  const waiting = await read(swap(NOW + 50));
  assert.deepEqual(value(waiting.walletSwap), { executableAt: NOW + 50, newKeyHash: hash(41), disputedAt: null, recoveryLocked: false });
  assert.match(waiting.findings[0]!.detail, /from block/);
  assert.equal(level(waiting, "wallet-swap"), "warning");
  assert.match((await read(swap(NOW))).findings[0]!.detail, /completed now/);
  assert.match((await read(swap(NOW).set(S, "ColdkeySwapDisputes", [WALLET], 99))).findings[0]!.detail, /disputed at block 99/);
  const locked = await read(new FakeChain().set(S, "ColdkeySwapDisputes", [WALLET], 0));
  assert.equal(value(locked.walletSwap)!.recoveryLocked, true);
  assert.match(locked.findings[0]!.detail, /kept the wallet locked/);
});

test("a swap that can no longer be disputed is not met with that advice", async () => {
  const swap = () => new FakeChain().set(S, "ColdkeySwapAnnouncements", [WALLET], [NOW, hash(41)]);
  assert.match((await read(swap())).findings[0]!.detail, /dispute it\.$/);
  for (const c of [swap().set(S, "ColdkeySwapDisputes", [WALLET], 99), new FakeChain().set(S, "ColdkeySwapDisputes", [WALLET], 0)]) {
    assert.doesNotMatch((await read(c)).findings[0]!.detail, /dispute it/);
  }
});

test("indirect control: limited by both permissions, delays added", async () => {
  const chain = new FakeChain().grants([A, "Any"], [B, "Staking"], [C, "Transfer", 50]);
  chain.grantsFor(A, [H1, "NonTransfer", 10], [H2, "Weights"], [WALLET, "Any"]); // NonTransfer keeps its own limits; Weights cannot act as a delegate
  chain.grantsFor(B, [H1, "Transfer"]); // cannot act as a delegate
  chain.grantsFor(C, [H1, "NonCritical"], [H2, "Any"]); // only Any may announce, so only Any can use a delayed permission
  const r = await read(chain);
  const found = value(r.indirectDelegates);
  assert.deepEqual(found.map((d) => [d.address, d.type, d.through, d.throughType, d.delayBlocks]), [
    [H1, "NonTransfer", A, "Any", 10],
    [H2, "Any", C, "Transfer", 50],
  ]);
  const first = found[0]!.permissions.powers.map((p) => p.id);
  assert.ok(first.includes("burn-stake") && !first.includes("send-tao"));
  assert.ok(ids(r).includes("indirect-can-destroy") && ids(r).includes("indirect-can-send"));
});

test("full control over a full-control delegate is an immediate warning", async () => {
  const r = await read(new FakeChain().grants([A, "Any"]).grantsFor(A, [B, "Any"]));
  assert.equal(level(r, "indirect-full-control"), "warning");
});

test("hotkeys, children, coming changes, auto-stake and stake", async () => {
  const chain = new FakeChain().set(S, "OwnedHotkeys", [WALLET], [H2, H1]);
  chain.set(S, "ChildKeys", [H1, 2], [[FULL / 2n, KID]]);
  chain.set(S, "PendingChildKeys", [1, H2], [[[FULL, KID]], BigInt(NOW + 9)]).set(S, "PendingChildKeys", [2, H2], [[], BigInt(NOW + 9)]);
  chain.set(S, "AutoStakeDestination", [WALLET, 2], H2).set(S, "AutoStakeDestination", [address(5), 1], H1);
  chain.stakes({ netuid: 2, hotkey: H1, stake: 1_500_000_001n, locked: 500_000_000n }, { netuid: 0, hotkey: H1, stake: 7n }, { netuid: 1, hotkey: H1, stake: 0n });
  const r = await read(chain);
  assert.deepEqual(value(r.hotkeys).toSorted(), [H1, H2].toSorted());
  assert.deepEqual(value(r.childHotkeys).map((c) => [c.hotkey, c.subnet, c.child, Math.round(c.sharePercent)]), [[H1, 2, KID, 50]]);
  assert.deepEqual(value(r.pendingChildHotkeys), [
    { hotkey: H2, subnet: 1, activeFrom: NOW + 9, children: [{ child: KID, sharePercent: 100 }] },
    { hotkey: H2, subnet: 2, activeFrom: NOW + 9, children: [] },
  ]);
  assert.deepEqual(value(r.autoStake), [{ subnet: 2, hotkey: H2 }]);
  assert.deepEqual(value(r.stake), [
    { subnet: 0, hotkey: H1, amount: "0.000000007" },
    { subnet: 2, hotkey: H1, amount: "1.500000001" },
  ]);
});

test("no locked amount is claimed, because the chain's stake answer always gives zero for it", async () => {
  const r = await read(new FakeChain().stakes({ netuid: 2, hotkey: H1, stake: 5n, locked: 0n }));
  assert.doesNotMatch(JSON.stringify(r.stake), /locked/);
});

test("too many hotkeys is reported, not cut short", async () => {
  const r = await read(new FakeChain().set(S, "OwnedHotkeys", [WALLET], Array.from({ length: 51 }, (_, i) => address(100 + i))));
  assert.equal(r.childHotkeys.ok, false);
  assert.match(r.couldNotCheck.join(), /owns 51 hotkeys/);
});

test("coming child changes are found for any number of hotkeys, in few requests", async () => {
  const own = Array.from({ length: 51 }, (_, i) => address(100 + i));
  const chain = new FakeChain().set(S, "OwnedHotkeys", [WALLET], own).set(S, "PendingChildKeys", [2, own[50]!], [[], 9n]).set(S, "PendingChildKeys", [2, H1], [[], 9n]);
  assert.deepEqual(value((await read(chain)).pendingChildHotkeys).map((p) => p.hotkey), [own[50]]);
  assert.ok(chain.requests.length < 40, String(chain.requests.length));
});

test("account notes: hotkey, missing account, probably keyless", async () => {
  assert.equal(level(await read(new FakeChain().set(S, "Owner", [WALLET], B)), "is-hotkey"), "note");
  assert.equal(level(await read(new FakeChain().set(S, "Owner", [WALLET], WALLET)), "is-hotkey"), undefined);
  assert.ok(ids(await read(new FakeChain().remove("System", "Account", [WALLET]))).includes("not-on-chain"));
  assert.ok(ids(await read(new FakeChain().account(WALLET, 0).grants([A, "Any"]))).includes("probably-keyless"));
});

test("warnings come first, then cautions, then notes", async () => {
  const levels = (await read(new FakeChain().grants([C, "Weights"], [A, "Staking"], [B, "Any"]))).findings.map((f) => f.level);
  assert.deepEqual(levels, ["warning", "caution", "note"]);
});

const PARTS: [label: string, part: string, says: RegExp][] = [
  ["System.Account", "account", /the account itself/],
  ["Proxy.Proxies", "delegates", /who can act for this wallet/],
  ["Proxy.Announcements", "announcements", /announced actions/],
  ["Proxy.AnnouncementValidFrom", "announcements", /announced actions/],
  ["LimitOrders.ApprovedOrders", "standingOrders", /limit orders/],
  ["SubtensorModule.ColdkeySwapAnnouncements", "walletSwap", /wallet swap/],
  ["SubtensorModule.ColdkeySwapDisputes", "walletSwap", /wallet swap/],
  ["SubtensorModule.OwnedHotkeys", "hotkeys", /hotkeys owned/],
  ["SubtensorModule.ChildKeys", "childHotkeys", /child hotkeys/],
  ["SubtensorModule.PendingChildKeys", "pendingChildHotkeys", /on the way/],
  ["SubtensorModule.AutoStakeDestination", "autoStake", /auto-stake/],
  ["StakeInfoRuntimeApi_get_stake_info_for_coldkey", "stake", /stake sits/],
];

for (const [label, part, says] of PARTS) {
  test(`a failed read of ${label} is "could not check", never empty`, async () => {
    const chain = new FakeChain().grants([A, "Transfer", 5]).set(S, "OwnedHotkeys", [WALLET], [H1]);
    chain.failWhen = (l) => (l === label ? "node trouble" : null);
    const r = await read(chain);
    const c = r[part as "stake"];
    assert.ok(!c.ok && /node trouble/.test(c.reason));
    assert.match(r.couldNotCheck.join("\n"), says);
  });
}

test("when delegates cannot be read, everything that depends on them is also unknown", async () => {
  const chain = new FakeChain();
  chain.failWhen = (l) => (l === "Proxy.Proxies" ? "node trouble" : null);
  const r = await read(chain);
  assert.deepEqual([r.delegates.ok, r.indirectDelegates.ok, r.announcements.ok], [false, false, false]);
});

test("when the rules cannot be read, each delegate stays listed with unknown power and a warning", async () => {
  const chain = new FakeChain().grants([A, "Staking"]);
  chain.failWhen = (l) => (l === "ProxyFilterRuntimeApi_get_proxy_filters" ? "node trouble" : null);
  const r = await read(chain);
  assert.equal(value(r.delegates)[0]!.type, "Staking");
  assert.equal(level(r, "unknown-power"), "warning");
  assert.equal(r.indirectDelegates.ok, false);
});

test("a failed fee read leaves fees unknown", async () => {
  const chain = new FakeChain().grants([A, "Staking"]);
  chain.failWhen = (l) => (l === "Proxy.RealPaysFeeConsentV1" ? "node trouble" : null);
  const r = await read(chain);
  assert.equal(value(r.delegates)[0]!.walletPaysFees.ok, false);
  assert.match(r.couldNotCheck.join(), /who pays the fees/);
});

test("orders cannot be judged without the block time", async () => {
  const chain = new FakeChain().orders({ id: 1, expiry: TIME });
  chain.failWhen = (l) => (l === "Timestamp.Now" ? "node trouble" : null);
  const r = await read(chain);
  assert.equal(r.standingOrders.ok, false);
  assert.equal(r.block.time, null);
});

test("a node that leaves out part of its answer is a failure, not an empty wallet", async () => {
  const chain = new FakeChain().grants([A, "Any"]);
  chain.omit = "Proxy.Proxies";
  const c = (await read(chain)).delegates;
  assert.ok(!c.ok && /left out/.test(c.reason));
});

test("units keeps exact amounts", () => {
  assert.deepEqual([0n, 1n, 1_000_000_000n, 21_000_000_123_456_789n].map(units), ["0", "0.000000001", "1", "21000000.123456789"]);
});
