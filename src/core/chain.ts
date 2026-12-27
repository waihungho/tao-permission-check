import { getDynamicBuilder, getLookupFn } from "@polkadot-api/metadata-builders";
import { decAnyMetadata, getSs58AddressInfo, unifyMetadata } from "@polkadot-api/substrate-bindings";
import type { Rpc } from "./rpc.ts";

const KEYS_PER_PAGE = 1000;
const MAX_KEYS = 20_000;

export type Codecs = ReturnType<typeof getDynamicBuilder>;

export const toHex = (b: Uint8Array): string => "0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export const fromHex = (h: string): Uint8Array =>
  Uint8Array.from(h.slice(2).match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

/** Bytes arrive as a Uint8Array or as hex, depending on the metadata shape. */
export const asHex = (x: unknown): string => (x instanceof Uint8Array ? toHex(x) : String(x));

/** Text chosen by a node must not be able to start a new line of its own in the output. */
export const oneLine = (s: string): string => s.replace(/\s+/g, " ");

export const asText = (x: unknown): string => {
  if (x instanceof Uint8Array) return oneLine(new TextDecoder().decode(x));
  const s = String(x);
  return oneLine(/^0x([0-9a-f]{2})*$/i.test(s) ? new TextDecoder().decode(fromHex(s)) : s);
};

/** Returns the address when it is a valid Bittensor address, otherwise null. */
export function parseAddress(input: string): string | null {
  const text = input.trim();
  const info = getSs58AddressInfo(text);
  return info.isValid && info.ss58Format === 42 && info.publicKey.length === 32 ? text : null;
}

export function codecsFrom(metadataHex: string): Codecs {
  return getDynamicBuilder(getLookupFn(unifyMetadata(decAnyMetadata(metadataHex as `0x${string}`))));
}

/** Reads one chain at one finalized block, using that block's own description of its data. */
export class Chain {
  readonly rpc: Rpc;
  readonly blockHash: string;
  readonly blockNumber: number;
  readonly runtimeVersion: number;
  readonly genesisHash: string;
  readonly #codecs: Codecs;

  private constructor(rpc: Rpc, hash: string, number: number, version: number, genesis: string, codecs: Codecs) {
    this.rpc = rpc;
    this.blockHash = hash;
    this.blockNumber = number;
    this.runtimeVersion = version;
    this.genesisHash = genesis;
    this.#codecs = codecs;
  }

  /** Uses the latest finalized block, unless an older block is named. Old blocks need an archive node. */
  static async open(rpc: Rpc, block?: string): Promise<Chain> {
    const hash = block ?? String(await rpc.request("chain_getFinalizedHead", []));
    const [header, runtime, genesis, metadata] = await Promise.all([
      rpc.request("chain_getHeader", [hash]) as Promise<{ number: string }>,
      rpc.request("state_getRuntimeVersion", [hash]) as Promise<{ specVersion: number }>,
      rpc.request("chain_getBlockHash", [0]),
      // Version 15 is the first that describes runtime calls as well as storage.
      rpc.request("state_call", ["Metadata_metadata_at_version", "0x0f000000", hash]),
    ]);
    return new Chain(rpc, hash, Number(header.number), runtime.specVersion, String(genesis), codecsFrom(String(metadata)));
  }

  /** Reads several values of one storage item. A missing value is undefined. */
  async get(pallet: string, item: string, keys: unknown[][]): Promise<unknown[]> {
    if (!keys.length) return [];
    const codec = this.#codecs.buildStorage(pallet, item);
    const encoded = keys.map((k) => codec.keys.enc(...k));
    const raw = await this.#values(encoded);
    return encoded.map((k) => {
      const v = raw.get(k);
      return v == null ? undefined : codec.value.dec(v);
    });
  }

  async getOne(pallet: string, item: string, ...key: unknown[]): Promise<unknown> {
    return (await this.get(pallet, item, [key]))[0];
  }

  /** Lists every entry whose key starts with the given values. */
  async entries(pallet: string, item: string, ...start: unknown[]): Promise<{ key: unknown[]; value: unknown }[]> {
    const codec = this.#codecs.buildStorage(pallet, item);
    const prefix = codec.keys.enc(...start);
    const keys: string[] = [];
    for (let after: string | null = null; ; ) {
      const page = (await this.rpc.request("state_getKeysPaged", [prefix, KEYS_PER_PAGE, after, this.blockHash])) as string[];
      keys.push(...page);
      if (page.length < KEYS_PER_PAGE) break;
      // Stopping early would hide entries, so fail instead of returning part of the list.
      if (keys.length >= MAX_KEYS) throw new Error(`more than ${MAX_KEYS} ${item} entries`);
      after = page.at(-1)!;
    }
    const raw = await this.#values(keys);
    return keys.flatMap((k) => {
      const v = raw.get(k);
      return v == null ? [] : [{ key: codec.keys.dec(k), value: codec.value.dec(v) }];
    });
  }

  async call(api: string, method: string, ...args: unknown[]): Promise<unknown> {
    const codec = this.#codecs.buildRuntimeCall(api, method);
    const out = await this.rpc.request("state_call", [`${api}_${method}`, toHex(codec.args.enc(args)), this.blockHash]);
    return codec.value.dec(String(out));
  }

  async #values(keys: string[]): Promise<Map<string, string | null>> {
    const pages: string[][] = [];
    for (let i = 0; i < keys.length; i += KEYS_PER_PAGE) pages.push(keys.slice(i, i + KEYS_PER_PAGE));
    const found = new Map<string, string | null>();
    for (const page of pages) {
      const sets = (await this.rpc.request("state_queryStorageAt", [page, this.blockHash])) as { changes: [string, string | null][] }[];
      for (const [k, v] of sets[0]?.changes ?? []) found.set(k, v);
      // A node must answer for every key. Silence is a failed read, not an empty value.
      for (const k of page) if (!found.has(k)) throw new Error("the node left out part of its answer");
    }
    return found;
  }
}
