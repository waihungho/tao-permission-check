// An in-memory chain. It stores values in the real encoding, using the saved
// description of runtime 602, so the tests go through the same decoding as real use.
// Every address is invented: 32 equal bytes.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { AccountId } from "@polkadot-api/substrate-bindings";
import { Chain, codecsFrom, toHex } from "../src/core/chain.ts";
import { NETWORKS } from "../src/core/networks.ts";
import { readWallet } from "../src/core/read.ts";
import { NodeError, type Rpc } from "../src/core/rpc.ts";
import type { Report } from "../src/core/types.ts";

const saved = JSON.parse(gunzipSync(readFileSync(new URL("data/runtime.json.gz", import.meta.url))).toString()) as {
  specVersion: number; metadata: string; filters: string;
};
export const codecs = codecsFrom(saved.metadata);
const filterCodec = codecs.buildRuntimeCall("ProxyFilterRuntimeApi", "get_proxy_filters").value;
const stakeCodec = codecs.buildRuntimeCall("StakeInfoRuntimeApi", "get_stake_info_for_coldkey").value;

export const address = (n: number): string => AccountId().dec(new Uint8Array(32).fill(n));
export const WALLET = address(1);
export const NOW = 10_000_000;
export const TIME = Date.UTC(2027, 0, 5);
/** The chain's cut-off for old announcements in these tests. */
export const CUTOFF = 9_442_682;
export const hash = (n: number): string => toHex(new Uint8Array(32).fill(n));

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const bytes = (s: string) => new TextEncoder().encode(s);
const nameOf = (c: { pallet_name: Uint8Array; call_name: Uint8Array }) => `${text(c.pallet_name)}.${text(c.call_name)}`;

type Grant = [delegate: string, type: string, delay?: number];

export class FakeChain implements Rpc {
  readonly node = "wss://fake.test";
  readonly storage = new Map<string, string>();
  readonly requests: { method: string; params: unknown[] }[] = [];
  closed = false;
  genesis: string = NETWORKS.finney.genesisHash;
  filters: string = saved.filters;
  stake = toHex(stakeCodec.enc([]));
  block = NOW;
  runtime = saved.specVersion;
  /** Return a reason to make a request fail. The label is a method, "Pallet.Item" or "Api_method". */
  failWhen: (label: string) => string | null = () => null;
  /** Leaves this item out of storage answers, as a faulty node might. */
  omit: string | null = null;

  constructor() {
    this.set("Timestamp", "Now", [], BigInt(TIME));
    this.set("Proxy", "AnnouncementValidFrom", [], CUTOFF);
    this.set("SubtensorModule", "NetworksAdded", [1], true);
    this.set("SubtensorModule", "NetworksAdded", [2], true);
    this.account(WALLET, 5);
  }

  set(pallet: string, item: string, key: unknown[], value: unknown): this {
    const c = codecs.buildStorage(pallet, item);
    this.storage.set(c.keys.enc(...key), toHex(c.value.enc(value)));
    return this;
  }

  remove(pallet: string, item: string, key: unknown[]): this {
    this.storage.delete(codecs.buildStorage(pallet, item).keys.enc(...key));
    return this;
  }

  account(who: string, nonce: number): this {
    return this.set("System", "Account", [who], { nonce, consumers: 0, providers: 1, sufficients: 0, data: { free: 1_500_000_000n, reserved: 93_000_000n, frozen: 0n, flags: 0n } });
  }

  grants(...grants: Grant[]): this {
    return this.grantsFor(WALLET, ...grants);
  }

  grantsFor(owner: string, ...grants: Grant[]): this {
    return this.set("Proxy", "Proxies", [owner], [grants.map(([delegate, type, delay = 0]) => ({ delegate, proxy_type: { type }, delay })), 0n]);
  }

  announce(delegate: string, ...list: { real?: string; height: number; call?: number }[]): this {
    return this.set("Proxy", "Announcements", [delegate], [list.map((a) => ({ real: a.real ?? WALLET, call_hash: hash(a.call ?? 7), height: a.height })), 0n]);
  }

  orders(...list: { id: number; expiry: number; status?: { type: string; value?: unknown } }[]): this {
    return this.set("LimitOrders", "ApprovedOrders", [WALLET], {
      highest_nonce: BigInt(list.length),
      orders: list.map((o, i) => [BigInt(i), { id: hash(o.id), commitment: toHex(new Uint8Array(64)), expiry: BigInt(o.expiry), status: o.status }]),
    });
  }

  stakes(...rows: { netuid: number; hotkey: string; stake: bigint; locked?: bigint }[]): this {
    this.stake = toHex(stakeCodec.enc(rows.map((r) => ({ coldkey: WALLET, locked: 0n, emission: 0n, tao_emission: 0n, drain: 0n, is_registered: true, ...r }))));
    return this;
  }

  /** Rewrites the chain's permission rules. Each rule has the decoded shape of one entry. */
  editFilters(edit: (rules: any[]) => any[]): this {
    this.filters = toHex(filterCodec.enc(edit(filterCodec.dec(this.filters))));
    return this;
  }

  /** A chain upgrade that lets an existing type make more calls. A name the chain does not know becomes a new call. */
  allow(type: string, ...calls: string[]): this {
    return this.#rule(type, (list, any) => [...list, ...calls.map((c) => any.find((x) => nameOf(x) === c) ?? { pallet_name: bytes(c.split(".")[0]!), call_name: bytes(c.split(".")[1]!), constraint: undefined, pallet_index: 250, call_index: 250 })]);
  }

  /** A chain upgrade that takes calls away from an existing type. */
  forbid(type: string, ...calls: string[]): this {
    return this.#rule(type, (list) => list.filter((c) => !calls.includes(nameOf(c))));
  }

  /** Gives a type exactly these calls, in the form of a saved file. */
  rules(type: string, lines: string[]): this {
    return this.#rule(type, () => []).allow(type, ...lines);
  }

  #rule(type: string, edit: (list: any[], any: any[]) => any[]): this {
    return this.editFilters((rules) => {
      const listOf = (t: string) => rules.find((r) => text(r.name) === t).filter_mode;
      listOf(type).value = edit(listOf(type).value, listOf("Any").value);
      return rules;
    });
  }

  async request(method: string, params: unknown[]): Promise<unknown> {
    this.requests.push({ method, params });
    const label = method === "state_call" ? String(params[0]) : (this.#item(params[0]) ?? method);
    const why = this.failWhen(label) ?? this.failWhen(method);
    if (why) throw new NodeError(why);
    switch (method) {
      case "chain_getFinalizedHead": return hash(9);
      case "chain_getHeader": return { number: "0x" + this.block.toString(16) };
      case "chain_getBlockHash": return this.genesis;
      case "state_getRuntimeVersion": return { specVersion: this.runtime };
      case "state_getKeysPaged": {
        const [prefix, count, after] = params as [string, number, string | null];
        return [...this.storage.keys()].filter((k) => k.startsWith(prefix) && (after === null || k > after)).sort().slice(0, count);
      }
      case "state_queryStorageAt": {
        const keys = (params[0] as string[]).filter((k) => this.omit === null || this.#item([k]) !== this.omit);
        return [{ block: params[1], changes: keys.map((k) => [k, this.storage.get(k) ?? null]) }];
      }
      case "state_call":
        if (label === "Metadata_metadata_at_version") return saved.metadata;
        if (label === "ProxyFilterRuntimeApi_get_proxy_filters") return this.filters;
        if (label === "StakeInfoRuntimeApi_get_stake_info_for_coldkey") return this.stake;
    }
    throw new Error(`the fake chain does not know ${method} ${label}`);
  }

  close(): void {
    this.closed = true;
  }

  #item(first: unknown): string | null {
    const key = Array.isArray(first) ? String(first[0] ?? "") : String(first ?? "");
    return ITEMS.get(key.slice(0, 66)) ?? null;
  }
}

const ITEMS = new Map(
  ([
    ["Proxy", "Proxies"], ["Proxy", "Announcements"], ["Proxy", "AnnouncementValidFrom"], ["Proxy", "RealPaysFeeConsentV1"], ["System", "Account"],
    ["Timestamp", "Now"], ["LimitOrders", "ApprovedOrders"],
    ...["Owner", "OwnedHotkeys", "ChildKeys", "PendingChildKeys", "NetworksAdded", "AutoStakeDestination", "ColdkeySwapAnnouncements", "ColdkeySwapDisputes"].map((i) => ["SubtensorModule", i]),
  ] as [string, string][]).map(([p, i]) => {
    const keys = codecs.buildStorage(p, i).keys as { enc: (...a: unknown[]) => string };
    return [keys.enc().slice(0, 66), `${p}.${i}`] as const;
  }),
);

/** Twenty seconds after the newest block, as on a healthy chain. */
export const clock = () => TIME + 20_000;

export async function read(chain: FakeChain): Promise<Report> {
  return readWallet(await Chain.open(chain), WALLET, clock);
}

/** Unwraps a successful part, and fails the test with the reason when it is not. */
export function value<T>(c: { ok: true; value: T } | { ok: false; reason: string }): T {
  if (!c.ok) throw new Error(`expected a value, got: ${c.reason}`);
  return c.value;
}
