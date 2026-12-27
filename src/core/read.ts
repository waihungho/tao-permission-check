import { asHex, type Chain, oneLine } from "./chain.ts";
import { findingsFor } from "./findings.ts";
import { LIMITS } from "./limits.ts";
import { networkNameFor } from "./networks.ts";
import { describe, FULL_CONTROL, permissionsOf, readFilters, through, toLines } from "./powers.ts";
import type {
  Account, Announcement, Check, ChildHotkey, Delegate, IndirectDelegate, PendingChildren, Report, StakePosition, StandingOrder, WalletSwap,
} from "./types.ts";

/** Child hotkeys need one lookup per hotkey, so very large operators are reported as not fully checked. */
const MAX_HOTKEYS_FOR_CHILDREN = 50;
/**
 * Older than this, a block no longer shows the present. Blocks come every 12 seconds and are final within
 * about a minute, so ten minutes is far outside normal, yet leaves room for a clock that is a little wrong.
 */
export const MAX_BLOCK_AGE_SECONDS = 600;
const NO_ACCOUNT = "5C4hrfjw9DjXZTzV3MwzrrAr9P1MJhSrvWGWqi1eSuyUpnhM";

type RawGrant = { delegate: string; proxy_type: { type: string }; delay: number };
type Grant = { address: string; type: string; delayBlocks: number };

async function attempt<T>(read: () => Promise<T>): Promise<Check<T>> {
  try {
    return { ok: true, value: await read() };
  } catch (e) {
    return { ok: false, reason: oneLine(e instanceof Error ? e.message : String(e)) };
  }
}

/** Runs a read that needs an earlier one. If the earlier one failed, this one could not be checked either. */
async function after<A, B>(first: Check<A>, read: (value: A) => Promise<B>): Promise<Check<B>> {
  return first.ok ? attempt(() => read(first.value)) : first;
}

/** Whole units from the chain's billionths, exactly. */
export function units(raw: unknown): string {
  const digits = BigInt(raw as bigint | number).toString().padStart(10, "0");
  const fraction = digits.slice(-9).replace(/0+$/, "");
  return digits.slice(0, -9) + (fraction && `.${fraction}`);
}

const share = (part: unknown): number => Number((BigInt(part as bigint) * 1_000_000n) / 0xffff_ffff_ffff_ffffn) / 10_000;

const grantsFrom = (raw: unknown): Grant[] =>
  ((raw as [RawGrant[], bigint] | undefined)?.[0] ?? []).map((g) => ({ address: g.delegate, type: oneLine(g.proxy_type.type), delayBlocks: g.delay }));

const unique = <T>(xs: T[]): T[] => [...new Set(xs)];

/** Names one saved call list: a type, or two types when someone acts through a delegate. */
export const callListName = (type: string, throughType?: string): string => (throughType ? `${type}, then ${throughType}` : type);

/** Reads everything the tool reports about one address, all at the same finalized block. */
export async function readWallet(chain: Chain, address: string, clock: () => number = Date.now): Promise<Report> {
  const M = "SubtensorModule";
  const now = chain.blockNumber;

  const [account, grants, filters, time, orders, walletSwap, hotkeys, autoStake, stake] = await Promise.all([
    attempt(async (): Promise<Account> => {
      const [a, owner] = await Promise.all([chain.getOne("System", "Account", address), chain.getOne(M, "Owner", address)]);
      const info = a as { nonce: number; data: { free: bigint; reserved: bigint } } | undefined;
      return {
        exists: info !== undefined,
        transactionsSigned: info?.nonce ?? 0,
        freeTao: units(info?.data.free ?? 0n),
        reservedTao: units(info?.data.reserved ?? 0n),
        hotkeyOwnedBy: owner === undefined || owner === NO_ACCOUNT || owner === address ? null : String(owner),
      };
    }),
    attempt(async () => grantsFrom(await chain.getOne("Proxy", "Proxies", address))),
    attempt(async () => readFilters(await chain.call("ProxyFilterRuntimeApi", "get_proxy_filters", undefined))),
    attempt(async () => Number(await chain.getOne("Timestamp", "Now"))),
    attempt(async () => chain.getOne("LimitOrders", "ApprovedOrders", address)),
    attempt(async (): Promise<WalletSwap | null> => {
      const [announced, disputed] = await Promise.all([
        chain.getOne(M, "ColdkeySwapAnnouncements", address),
        chain.getOne(M, "ColdkeySwapDisputes", address),
      ]);
      if (announced === undefined && disputed === undefined) return null;
      const [executableAt, newKeyHash] = (announced as [number, unknown] | undefined) ?? [null, null];
      return {
        executableAt,
        newKeyHash: newKeyHash === null ? null : asHex(newKeyHash),
        disputedAt: disputed ? Number(disputed) : null,
        recoveryLocked: disputed === 0,
      };
    }),
    attempt(async () => (((await chain.getOne(M, "OwnedHotkeys", address)) as string[] | undefined) ?? []).toSorted()),
    attempt(async () =>
      (await chain.entries(M, "AutoStakeDestination", address))
        .map(({ key, value }) => ({ subnet: Number(key[1]), hotkey: String(value) }))
        .sort((a, b) => a.subnet - b.subnet),
    ),
    attempt(async (): Promise<StakePosition[]> => {
      const rows = (await chain.call("StakeInfoRuntimeApi", "get_stake_info_for_coldkey", address)) as {
        netuid: number; hotkey: string; stake: bigint;
      }[];
      return rows
        .filter((r) => BigInt(r.stake) > 0n)
        .map((r) => ({ subnet: r.netuid, hotkey: r.hotkey, amount: units(r.stake) }))
        .sort((a, b) => a.subnet - b.subnet || Number(b.amount) - Number(a.amount));
    }),
  ]);

  const [delegates, indirectDelegates, announcements, childHotkeys, pendingChildHotkeys] = await Promise.all([
    after(grants, async (gs): Promise<Delegate[]> => {
      const pays = await attempt(() => chain.get("Proxy", "RealPaysFeeConsentV1", gs.map((g) => [address, g.address])));
      return gs.map((g, i) => ({
        ...g,
        walletPaysFees: pays.ok ? { ok: true as const, value: pays.value[i] !== undefined } : pays,
        permissions: permissionsOf(g.type, filters),
      }));
    }),
    after(grants, async (gs): Promise<IndirectDelegate[]> => {
      if (!gs.length) return [];
      if (!filters.ok) throw new Error(filters.reason);
      const middle = unique(gs.map((g) => g.address)).filter((a) => a !== address);
      const theirs = new Map((await chain.get("Proxy", "Proxies", middle.map((a) => [a]))).map((raw, i) => [middle[i]!, grantsFrom(raw)]));
      const found: IndirectDelegate[] = [];
      for (const inner of gs) {
        for (const outer of theirs.get(inner.address) ?? []) {
          if (outer.address === address || outer.address === inner.address) continue;
          const [a, b] = [filters.value.get(outer.type), filters.value.get(inner.type)];
          if (!a || !b) throw new Error(`a delegate of a delegate has an unknown permission type (${outer.type} through ${inner.type})`);
          // A delayed permission is used by announcing, which only full control over the delegate allows.
          if (inner.delayBlocks > 0 && !a.has("Proxy.announce")) continue;
          const both = through(a, b);
          if (!both) continue;
          found.push({
            address: outer.address, type: outer.type, through: inner.address, throughType: inner.type,
            delayBlocks: outer.delayBlocks + inner.delayBlocks, permissions: describe(both, filters.value.get(FULL_CONTROL)),
          });
        }
      }
      return found;
    }),
    after(grants, async (gs): Promise<Announcement[]> => {
      const who = unique(gs.map((g) => g.address));
      const [raw, cutoff] = await Promise.all([
        chain.get("Proxy", "Announcements", who.map((a) => [a])),
        chain.getOne("Proxy", "AnnouncementValidFrom"),
      ]);
      return raw.flatMap((entry, i) =>
        ((entry as [{ real: string; call_hash: unknown; height: number }[], bigint] | undefined)?.[0] ?? [])
          .filter((a) => a.real === address)
          .map((a): Announcement => {
            const base = { delegate: who[i]!, callHash: asHex(a.call_hash), height: a.height };
            if (cutoff !== undefined && a.height < Number(cutoff)) return { ...base, state: "expired", readyAt: null, readyFor: [] };
            // The chain also runs announcements of a delegate that needs none, with no wait at all.
            // Only the action's fingerprint is public, so any of the delegate's permissions may be the one that fits.
            const readyFor = gs.filter((g) => g.address === who[i]).map((g) => ({ type: g.type, readyAt: a.height + g.delayBlocks })).sort((x, y) => x.readyAt - y.readyAt);
            const readyAt = readyFor[0]!.readyAt;
            return { ...base, state: now >= readyAt ? "ready" : "waiting", readyAt, readyFor };
          }),
      );
    }),
    after(hotkeys, async (hs): Promise<ChildHotkey[]> => {
      tooManyHotkeys(hs);
      const rows = await Promise.all(hs.map((h) => chain.entries(M, "ChildKeys", h)));
      return rows.flatMap((entries, i) =>
        entries.flatMap(({ key, value }) =>
          (value as [bigint, string][]).map(([part, child]) => ({ hotkey: hs[i]!, subnet: Number(key[1]), child, sharePercent: share(part) })),
        ),
      );
    }),
    after(hotkeys, async (hs): Promise<PendingChildren[]> => {
      if (!hs.length) return [];
      // The chain keeps only a handful of these at a time, so listing them all is far quicker than
      // asking about every hotkey on every subnet.
      return (await chain.entries(M, "PendingChildKeys"))
        .filter((e) => hs.includes(String(e.key[1])))
        .map(({ key, value }) => {
          const [children, activeFrom] = value as [[bigint, string][], bigint];
          return { subnet: Number(key[0]), hotkey: String(key[1]), activeFrom: Number(activeFrom), children: children.map(([part, child]) => ({ child, sharePercent: share(part) })) };
        })
        .sort((a, b) => a.subnet - b.subnet || (a.hotkey < b.hotkey ? -1 : 1));
    }),
  ]);

  const standingOrders = await after(orders, async (raw): Promise<StandingOrder[]> => {
    const list = (raw as { orders: [number, { id: unknown; expiry: bigint; status?: { type: string } }][] } | undefined)?.orders ?? [];
    if (list.length && !time.ok) throw new Error(`the block time is unknown: ${time.reason}`);
    const clock = time.ok ? time.value : 0;
    return list.map(([, o]) => {
      const ended = o.status?.type === "Fulfilled" || o.status?.type === "Cancelled";
      const state = ended ? "finished" : Number(o.expiry) < clock ? "expired" : o.status?.type === "PartiallyFilled" ? "partly-filled" : "open";
      return { id: asHex(o.id), expiresAt: new Date(Number(o.expiry)).toISOString(), state };
    });
  });

  // The lists behind each permission, so that a later check can name the exact calls that changed.
  const callLists: Record<string, string[]> = {};
  if (filters.ok) {
    for (const d of delegates.ok ? delegates.value : []) {
      const calls = filters.value.get(d.type);
      if (calls) callLists[callListName(d.type)] = toLines(calls);
    }
    for (const d of indirectDelegates.ok ? indirectDelegates.value : []) {
      callLists[callListName(d.type, d.throughType)] = toLines(through(filters.value.get(d.type)!, filters.value.get(d.throughType)!)!);
    }
  }

  const ageSeconds = time.ok ? Math.round((clock() - time.value) / 1000) : null;
  const facts = {
    account, delegates, indirectDelegates, announcements, standingOrders, walletSwap,
    hotkeys, childHotkeys, pendingChildHotkeys, autoStake, stake,
  };
  return {
    format: "tao-permission-check/report",
    version: 1,
    address,
    network: { name: networkNameFor(chain.genesisHash), genesisHash: chain.genesisHash, node: chain.rpc.node, runtimeVersion: chain.runtimeVersion },
    block: { number: now, hash: chain.blockHash, time: time.ok ? new Date(time.value).toISOString() : null, ageSeconds },
    ...facts,
    callLists,
    findings: findingsFor(facts, now),
    couldNotCheck: [...ageProblem(ageSeconds, time), ...failures(facts)],
    limits: LIMITS,
  };
}

/** An old block may hide a new delegate, so its answers are not about the present. */
function ageProblem(age: number | null, time: Check<number>): string[] {
  if (age === null) return [`Could not check how old the node's newest block is: ${time.ok ? "no time" : time.reason}.`];
  if (age > MAX_BLOCK_AGE_SECONDS) {
    return [`Could not check the present: the node's newest block is ${ageText(age)} old, and anything newer is missing here. The node is behind, or the chain has stopped. Try another node.`];
  }
  if (age < -MAX_BLOCK_AGE_SECONDS) {
    return [`Could not check how old the node's newest block is: its time is ${ageText(-age)} ahead of this computer's clock. Correct the clock and try again.`];
  }
  return [];
}

const ageText = (seconds: number) => (seconds < 7200 ? `${Math.round(seconds / 60)} minutes` : seconds < 172_800 ? `${Math.round(seconds / 3600)} hours` : `${Math.round(seconds / 86_400)} days`);

function tooManyHotkeys(hotkeys: string[]): void {
  if (hotkeys.length > MAX_HOTKEYS_FOR_CHILDREN) {
    throw new Error(`this wallet owns ${hotkeys.length} hotkeys, and the tool looks up at most ${MAX_HOTKEYS_FOR_CHILDREN}`);
  }
}

const PARTS = {
  account: "the account itself",
  delegates: "who can act for this wallet",
  indirectDelegates: "who can act through its delegates",
  announcements: "announced actions",
  standingOrders: "standing limit orders",
  walletSwap: "a pending wallet swap",
  hotkeys: "hotkeys owned",
  childHotkeys: "child hotkeys",
  pendingChildHotkeys: "child hotkey changes on the way",
  autoStake: "auto-stake settings",
  stake: "where stake sits",
} as const;

export type Facts = Pick<Report, keyof typeof PARTS>;

function failures(facts: Facts): string[] {
  const out = (Object.keys(PARTS) as (keyof Facts)[]).flatMap((k) => {
    const f = facts[k];
    return f.ok ? [] : [`Could not check ${PARTS[k]}: ${f.reason}.`];
  });
  for (const d of facts.delegates.ok ? facts.delegates.value : []) {
    if (!d.permissions.ok) out.push(`Could not check what ${d.address} may do as ${d.type}: ${d.permissions.reason}.`);
    if (!d.walletPaysFees.ok) out.push(`Could not check who pays the fees of ${d.address}: ${d.walletPaysFees.reason}.`);
  }
  return unique(out);
}
