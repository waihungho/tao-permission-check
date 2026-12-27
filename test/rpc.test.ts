import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { connect, connectToAny } from "../src/core/rpc.ts";

const Real = globalThis.WebSocket;
afterEach(() => void (globalThis.WebSocket = Real));

type Behaviour = { open?: boolean; reply?: (msg: { id: number; method: string }, ws: Fake) => void };
class Fake {
  onopen?: () => void; onerror?: () => void; onclose?: () => void; onmessage?: (e: { data: string }) => void;
  readonly #b: Behaviour;
  constructor(b: Behaviour) {
    this.#b = b;
    setImmediate(() => (b.open === false ? this.onerror?.() : b.open && this.onopen?.()));
  }
  send(text: string) {
    setImmediate(() => this.#b.reply?.(JSON.parse(text), this));
  }
  answer(x: unknown) {
    this.onmessage?.({ data: typeof x === "string" ? x : JSON.stringify(x) });
  }
  close() {
    this.onclose?.();
  }
}
/** Replaces the network with one behaviour for each node address. */
function network(nodes: Record<string, Behaviour>) {
  globalThis.WebSocket = function (url: string) {
    if (!nodes[url]) throw new SyntaxError("bad address");
    return new Fake(nodes[url]);
  } as unknown as typeof WebSocket;
}
const works: Behaviour = { open: true, reply: (m, ws) => ws.answer({ id: m.id, result: m.method }) };

test("matches answers that arrive in a different order", async () => {
  const held: (() => void)[] = [];
  network({ a: { open: true, reply: (m, ws) => { held.push(() => ws.answer({ id: m.id, result: m.method })); if (held.length === 2) held.reverse().forEach((f) => f()); } } });
  const rpc = await connect("a");
  assert.deepEqual(await Promise.all([rpc.request("one", []), rpc.request("two", [])]), ["one", "two"]);
  rpc.close();
});

test("an error from the node is a failure with its reason", async () => {
  network({ a: { open: true, reply: (m, ws) => ws.answer({ id: m.id, error: { message: "limit reached" } }) } });
  await assert.rejects((await connect("a")).request("x", []), /limit reached/);
});

test("a silent node times out, both when opening and when asked", async () => {
  network({ quiet: {}, deaf: { open: true } });
  await assert.rejects(connect("quiet", 30), /did not answer/);
  await assert.rejects((await connect("deaf", 30)).request("x", []), /did not answer x/);
});

test("a dropped connection fails waiting and later requests", async () => {
  network({ a: { open: true, reply: (_m, ws) => ws.close() } });
  const rpc = await connect("a");
  await assert.rejects(rpc.request("x", []), /closed/);
  await assert.rejects(rpc.request("y", []), /closed/);
});

test("an answer that is not JSON is a failure", async () => {
  network({ a: { open: true, reply: (_m, ws) => ws.answer("<html>") } });
  await assert.rejects((await connect("a")).request("x", []), /not valid JSON/);
});

test("tries the next node, and lists every failure when none works", async () => {
  network({ down: { open: false }, up: works });
  const rpc = await connectToAny(["not a url", "down", "up"]);
  assert.equal(rpc.node, "up");
  rpc.close();
  await assert.rejects(connectToAny(["not a url", "down"]), /not a usable node address.*; .*failed/);
});

test("a failed connection leaves no timer running, so the command can exit", async () => {
  network({ down: { open: false } });
  await assert.rejects(connect("down"), /failed/);
  assert.ok(!process.getActiveResourcesInfo().includes("Timeout"));
});
