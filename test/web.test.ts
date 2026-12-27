import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LIMITS } from "../src/core/limits.ts";
import { NETWORKS } from "../src/core/networks.ts";
import { type El, errorView, reportView, textOf } from "../src/web/view.ts";
import { address, FakeChain, NOW, read, TIME, WALLET } from "./fake-chain.ts";

const [A, B, H] = [2, 3, 11].map(address) as [string, string, string];
const S = "SubtensorModule";
const page = (name: string) => readFileSync(new URL(`../src/web/${name}`, import.meta.url), "utf8");
const all = (e: El | string): El[] => (typeof e === "string" ? [] : [e, ...e.children.flatMap(all)]);

test("shows warnings, both permissions of an indirect delegate, and every section", async () => {
  const chain = new FakeChain().grants([A, "Any"], [B, "SmallTransfer"], [B, "Transfer", 100]).grantsFor(A, [H, "NonTransfer"]);
  chain.announce(B, { height: NOW }).orders({ id: 1, expiry: TIME + 1 }).set(S, "OwnedHotkeys", [WALLET], [H]).set(S, "ChildKeys", [H, 1], [[1n, B]]);
  chain.set(S, "PendingChildKeys", [2, H], [[], 5n]).set(S, "AutoStakeDestination", [WALLET, 1], H).set(S, "ColdkeySwapAnnouncements", [WALLET], [NOW, new Uint8Array(32)].map((x) => (x instanceof Uint8Array ? "0x" + "00".repeat(32) : x)));
  chain.stakes({ netuid: 1, hotkey: H, stake: 5n });
  const text = textOf(reportView(await read(chain)));
  for (const part of ["things to look at", "Move the whole wallet to a new key", "under 0.5 TAO per call", "NonTransfer, then Any", "from block", "Open, until", "All children are removed", "Yes. See the warning above.", "0.000000005 alpha"]) {
    assert.ok(text.includes(part), part);
  }
});

test("full control leads, and its long list starts closed", async () => {
  const view = reportView(await read(new FakeChain().grants([A, "Any"])));
  const full = all(view).find((e) => e.attrs?.["class"] === "full")!;
  assert.match(textOf(full), /^Full control of this wallet Show the \d+ powers/);
  assert.equal(full.children[1] && (full.children[1] as El).attrs?.["open"], undefined);
});

test("a staking grant is a caution with its own heading, not an alarm", async () => {
  const view = reportView(await read(new FakeChain().grants([A, "Staking"])));
  assert.match(textOf(view), /No warning, but 1 caution/);
  assert.ok(all(view).some((e) => e.tag === "li" && e.attrs?.["class"] === "caution"));
  assert.ok(!all(view).some((e) => e.tag === "li" && e.attrs?.["class"] === "warning"));
});

test("a quiet result does not claim more than was checked", async () => {
  const text = textOf(reportView(await read(new FakeChain())));
  assert.match(text, /No warning at this block/);
  assert.match(text, /not proof that the wallet is secure/);
  assert.match(text, /holds the wallet's key can still do everything/);
});

test("a hotkey leads with that fact and names the owner, instead of saying there is no warning", async () => {
  const headline = (v: El) => textOf(all(v).find((e) => e.attrs?.["id"] === "result")!);
  const hotkey = () => new FakeChain().set(S, "Owner", [WALLET], B).remove("System", "Account", [WALLET]);
  const view = reportView(await read(hotkey()));
  assert.equal(headline(view), "This is a hotkey, check the wallet that owns it");
  assert.ok(textOf(view).includes(B));
  assert.doesNotMatch(textOf(view), /No warning at this block|risks this tool checks for was found|has no account/);
  assert.match(textOf(reportView(await read(hotkey().grants([A, "Any"])))), /also has 1 thing to look at/);
  assert.equal(headline(reportView(await read(new FakeChain().remove("System", "Account", [WALLET])))), "The chain has no account for this address");
});

test("a failed part is shown as unknown and opened, and no good news is given", async () => {
  const chain = new FakeChain();
  chain.failWhen = (l) => (["Proxy.Proxies", "SubtensorModule.OwnedHotkeys"].includes(l) ? "node trouble" : null);
  const view = reportView(await read(chain));
  const text = textOf(view);
  assert.match(text, /Some parts could not be read/);
  assert.doesNotMatch(text, /No warning at this block|No delegates at this block|risks this tool checks for was found/);
  const open = all(view).filter((e) => e.tag === "details" && e.attrs?.["open"] === "").map((e) => textOf(e.children[0]!));
  assert.ok(open.some((t) => /Hotkeys owned\s+could not check/.test(t)));
});

test("the main limits sit beside every result", async () => {
  for (const chain of [new FakeChain(), new FakeChain().grants([A, "Any"])]) assert.match(textOf(reportView(await read(chain))), /copy of your key.*See all limits/);
});

test("the error view says that nothing is known", () => {
  assert.match(textOf(errorView("No node could be reached")), /Nothing is known about this wallet/);
});

test("no page text calls a wallet safe", async () => {
  const views = [await read(new FakeChain()), await read(new FakeChain().grants([A, "Any"], [B, "Staking"]))].map((r) => textOf(reportView(r)));
  for (const t of [...views, ...LIMITS, page("index.html")]) assert.doesNotMatch(t, /\bsafe\b/i);
});

test("the page may connect only to the listed nodes, and loads nothing from elsewhere", () => {
  const html = page("index.html");
  const policy = /Content-Security-Policy" content="([^"]+)"/.exec(html)![1]!;
  const allowed = /connect-src ([^;]+)/.exec(policy)![1]!.split(" ");
  const nodes: string[] = Object.values(NETWORKS).flatMap((n) => [...n.nodes]);
  for (const n of nodes) assert.ok(allowed.some((a) => n === a || n.startsWith(`${a}/`)), n);
  assert.equal(allowed.length, nodes.length);
  assert.match(policy, /default-src 'none'/);
  assert.doesNotMatch(html.replace(/<a [^>]*>/g, ""), /(src|href)="(https?:)?\/\//);
  assert.doesNotMatch(page("main.ts"), /localStorage|sessionStorage|cookie|innerHTML|fetch\(/);
});
