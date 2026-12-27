import { networkNameFor } from "./networks.ts";
import { FULL_CONTROL, fromLines, powersOf, ruleFor } from "./powers.ts";
import { callListName } from "./read.ts";
import type { Check, Power, Report } from "./types.ts";

/** One saved line. The key says what it is; the detail is what must stay the same. */
const FEES_UNKNOWN = "fees unknown";

type Entry = { about: string; detail: string };
type Entries = Record<string, Entry>;

/** Raise this when the shape or the meaning of the saved file changes. Version 1 kept only a fingerprint of each call list. */
const FILE_VERSION = 2;

export interface SavedPermissions {
  format: "tao-permission-check/permissions";
  version: typeof FILE_VERSION;
  address: string;
  network: { name: string; genesisHash: string };
  savedAt: { block: number; runtimeVersion: number };
  /** Who may act, and the other settings that decide it. Any difference here is a change. */
  permissions: Entries;
  /** The exact calls each permission allowed, one line each. The chain can change these without touching the wallet. */
  callLists: Record<string, string[]>;
}

export interface Change {
  kind: "added" | "removed" | "changed";
  about: string;
  before?: string;
  after?: string;
}

export interface CallChange {
  call: string;
  /** Set when the chain limits the call. A new limit shows as one call removed and one added. */
  limit?: string;
  /** What the call does in plain words. Null when this tool has no words for it. */
  meaning: string | null;
  kind: Power["kind"] | "unknown";
}

/** A permission the wallet had already given, whose meaning the chain has changed. */
export interface RuleChange {
  permission: string;
  heldBy: string[];
  /** What the permission allowed when the file was saved, in plain words. */
  approved: string[];
  added: CallChange[];
  removed: CallChange[];
  /** Powers it did not have before, or that had a tighter limit. */
  newPowers: string[];
  /** Powers it no longer has, or that now have a tighter limit. */
  lostPowers: string[];
  /** Whether this fails the check: a power came or went, or a call was added that this tool cannot explain. */
  matters: boolean;
  /** Full control always covers every call, so a new call there gives nothing new. */
  fullControl: boolean;
}

export interface Comparison {
  format: "tao-permission-check/comparison";
  version: 1;
  address: string;
  result: "unchanged" | "changed" | "incomplete";
  savedAt: { block: number; runtimeVersion: number };
  checkedAt: { block: number; runtimeVersion: number };
  /** Differences that make the check fail. */
  changes: Change[];
  /** Permissions that the chain itself changed. Those that matter make the check fail too. */
  ruleChanges: RuleChange[];
  /** Differences worth knowing that do not make the check fail. */
  notices: string[];
  couldNotCheck: string[];
}

export class SavedFileError extends Error {
  override name = "SavedFileError";
}

const powerLabel = (p: Power): string => p.label + (p.limit ? ` (${p.limit})` : "");
const powerLabels = (lines: readonly string[]): string[] => powersOf(fromLines(lines)).map(powerLabel);

/** The call list a saved line depends on, if any. The key holds the types, so old and new files are read the same way. */
function listNameOf(key: string): string | null {
  // delegate/<address>/<type>/<delay> or indirect/<through>/<its type>/<address>/<type>/<delay>
  const parts = key.split("/");
  if (parts[0] === "delegate" && parts[2]) return callListName(parts[2]);
  return parts[0] === "indirect" && parts[2] && parts[4] ? callListName(parts[4], parts[2]) : null;
}

/** Everything that decides who controls the wallet. Balances and stake are left out because they change all the time. */
function collect(r: Report): Pick<SavedPermissions, "permissions" | "callLists"> {
  const permissions: Entries = {};
    const put = (key: string, about: string, detail: string) => {
    permissions[key] = { about, detail };
  };
  const each = <T>(c: Check<T[]>, f: (x: T) => void) => c.ok && c.value.forEach(f);

  each(r.delegates, (d) => {
    const key = `delegate/${d.address}/${d.type}/${d.delayBlocks}`;
    const pays = d.walletPaysFees.ok ? (d.walletPaysFees.value ? "wallet pays its fees" : "pays its own fees") : FEES_UNKNOWN;
    put(key, `${d.address} may act as ${d.type}, delay ${d.delayBlocks} blocks`, pays);
  });
  each(r.indirectDelegates, (d) =>
    put(`indirect/${d.through}/${d.throughType}/${d.address}/${d.type}/${d.delayBlocks}`,
      `${d.address} may act through ${d.through} (${d.type}, then ${d.throughType}), delay ${d.delayBlocks} blocks`, "allowed by both permissions"));
  each(r.announcements, (a) => {
    // Announcements that can never run carry no power, so they are not worth a failure.
    if (a.readyAt !== null) put(`announcement/${a.delegate}/${a.callHash}/${a.height}`, `${a.delegate} announced action ${a.callHash}`, `can run from block ${a.readyAt}`);
  });
  each(r.standingOrders, (o) => {
    if (o.state === "open" || o.state === "partly-filled") put(`order/${o.id}`, `standing limit order ${o.id}`, `until ${o.expiresAt}`);
  });
  if (r.walletSwap.ok && r.walletSwap.value) {
    const s = r.walletSwap.value;
    put("wallet-swap", "pending move to a new key", `new key hash ${s.newKeyHash ?? "none"}, from block ${s.executableAt ?? "none"}, disputed at ${s.disputedAt ?? "never"}${s.recoveryLocked ? ", locked" : ""}`);
  }
  each(r.hotkeys, (h) => put(`hotkey/${h}`, `hotkey ${h}`, "owned"));
  each(r.childHotkeys, (c) => put(`child/${c.hotkey}/${c.subnet}/${c.child}`, `child hotkey ${c.child} of ${c.hotkey} on subnet ${c.subnet}`, `${c.sharePercent}%`));
  each(r.pendingChildHotkeys, (p) =>
    put(`pending-children/${p.hotkey}/${p.subnet}`, `child hotkey change for ${p.hotkey} on subnet ${p.subnet}`,
      `from block ${p.activeFrom}: ${p.children.map((c) => `${c.child} ${c.sharePercent}%`).join(", ") || "remove all"}`));
  each(r.autoStake, (a) => put(`auto-stake/${a.subnet}`, `auto-stake on subnet ${a.subnet}`, a.hotkey));
  return { permissions: sorted(permissions), callLists: sorted(r.callLists) };
}

const sorted = <T>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
const at = (r: Report) => ({ block: r.block.number, runtimeVersion: r.network.runtimeVersion });

/** Balances and stake may fail without affecting the comparison. Everything else must have been read. */
const gaps = (r: Report): string[] => r.couldNotCheck.filter((line) => !/^Could not check (where stake sits|the account itself):/.test(line));

export function save(r: Report): SavedPermissions {
  const missing = gaps(r);
  if (missing.length) throw new SavedFileError(`Nothing was saved, because the result is incomplete. ${missing.join(" ")}`);
  return {
    format: "tao-permission-check/permissions",
    version: FILE_VERSION,
    address: r.address,
    network: { name: r.network.name, genesisHash: r.network.genesisHash },
    savedAt: at(r),
    ...collect(r),
  };
}

export function parseSaved(text: string): SavedPermissions {
  let x: Partial<SavedPermissions>;
  try {
    x = JSON.parse(text);
  } catch {
    throw new SavedFileError("The saved permissions file is not valid JSON.");
  }
  const isObject = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isObject(x) || x.format !== "tao-permission-check/permissions") throw new SavedFileError("This is not a saved permissions file.");
  const version: unknown = x.version;
  if (version === 1) {
    throw new SavedFileError(`This file was saved by an early version of this tool (file version 1). It does not hold the list of allowed calls, so a chain upgrade could not be explained. Look at the wallet again, then replace the file with "save".`);
  }
  if (typeof version === "number" && version > FILE_VERSION) {
    throw new SavedFileError(`This file was saved by a newer version of this tool (file version ${version}). This version reads file version ${FILE_VERSION}. Update the tool.`);
  }
  if (version !== FILE_VERSION) throw new SavedFileError("The saved permissions file has no usable version number. Save it again.");
  const entriesOk = isObject(x.permissions) && Object.values(x.permissions!).every((e) => isObject(e) && typeof e.about === "string" && typeof e.detail === "string");
  if (typeof x.address !== "string" || typeof x.network?.genesisHash !== "string" || typeof x.savedAt?.block !== "number" || !entriesOk || !isObject(x.callLists)
    || !Object.values(x.callLists!).every((l) => Array.isArray(l) && l.every((c) => typeof c === "string"))) {
    throw new SavedFileError("The saved permissions file is damaged. Save it again.");
  }
  return x as SavedPermissions;
}

export function compare(saved: SavedPermissions, r: Report): Comparison {
  if (saved.address !== r.address) throw new SavedFileError("The saved file is for a different address.");
  if (saved.network.genesisHash !== r.network.genesisHash) {
    throw new SavedFileError(`The saved file is for network ${networkNameFor(saved.network.genesisHash)}, but the node is on ${r.network.name}.`);
  }
  const now = collect(r);
  const couldNotCheck = gaps(r);
  // An out-of-date node would show old permissions and make a new delegate look absent.
  if (r.block.number < saved.savedAt.block) {
    couldNotCheck.push(`Could not check the present: the node's latest block, ${r.block.number}, is older than the saved file. Use another node.`);
  }
  const changes: Change[] = [];
  const notices: string[] = [];

  for (const [key, was] of Object.entries(saved.permissions)) {
    const is = now.permissions[key];
    if (!is) {
      // A missing line may only mean that part could not be read this time.
      if (!partWasRead(key, r)) continue;
      if (key.startsWith("announcement/") || key.startsWith("order/")) notices.push(`No longer active: ${was.about}.`);
      else changes.push({ kind: "removed", about: was.about, before: withPowers(key, was.detail, saved.callLists) });
    } else if (is.detail !== was.detail && is.detail !== FEES_UNKNOWN) {
      changes.push({ kind: "changed", about: is.about, before: was.detail, after: is.detail });
    }
  }
  for (const [key, is] of Object.entries(now.permissions)) {
    if (!saved.permissions[key]) changes.push({ kind: "added", about: is.about, after: withPowers(key, is.detail, now.callLists) });
  }
  const ruleChanges = rulesChanged(saved, now, couldNotCheck);
  const loud = changes.length > 0 || ruleChanges.some((c) => c.matters);
  return {
    format: "tao-permission-check/comparison",
    version: 1,
    address: r.address,
    result: loud ? "changed" : couldNotCheck.length ? "incomplete" : "unchanged",
    savedAt: saved.savedAt,
    checkedAt: at(r),
    changes,
    ruleChanges,
    notices,
    couldNotCheck,
  };
}

/** Adds what the permission allows to a line that appears or disappears. */
function withPowers(key: string, detail: string, lists: Record<string, string[]>): string {
  const name = listNameOf(key);
  if (!name) return detail;
  const list = lists[name];
  return `${list ? powerLabels(list).join("; ") || "no power this tool names" : "powers unknown"}. ${detail[0]!.toUpperCase()}${detail.slice(1)}.`;
}

function callChange(line: string): CallChange {
  const [[call, limit]] = [...fromLines([line])] as [[string, string | null]];
  const rule = ruleFor(call);
  return { call, ...(limit === null ? {} : { limit }), meaning: rule?.label ?? null, kind: rule?.kind ?? "unknown" };
}

/** Compares the call lists behind every permission that was there before and still is. */
function rulesChanged(saved: SavedPermissions, now: Pick<SavedPermissions, "permissions" | "callLists">, couldNotCheck: string[]): RuleChange[] {
  const holders = new Map<string, string[]>();
  for (const key of Object.keys(saved.permissions)) {
    const name = listNameOf(key);
    const still = now.permissions[key];
    if (name && still) holders.set(name, [...(holders.get(name) ?? []), still.about]);
  }
  const out: RuleChange[] = [];
  for (const [permission, heldBy] of holders) {
    const [before, after] = [saved.callLists[permission], now.callLists[permission]];
    if (!after) continue; // Already listed as something that could not be checked.
    if (!before) {
      couldNotCheck.push(`Could not check whether ${permission} still allows the same calls: the saved file does not list them. Save it again.`);
      continue;
    }
    const [old, current] = [new Set(before), new Set(after)];
    const added = after.filter((c) => !old.has(c)).map(callChange);
    const removed = before.filter((c) => !current.has(c)).map(callChange);
    if (!added.length && !removed.length) continue;
    const [newPowers, lostPowers] = [gained(before, after), gained(after, before)];
    const widest = permission.split(", then ").every((t) => t === FULL_CONTROL);
    const fullControl = widest && ["Balances.transfer_all", "SubtensorModule.swap_coldkey"].every((c) => current.has(c));
    out.push({
      permission, heldBy, approved: powerLabels(before), added: worstFirst(added), removed: worstFirst(removed), newPowers, lostPowers, fullControl,
      matters: !fullControl && (widest || newPowers.length > 0 || lostPowers.length > 0 || added.some((c) => c.meaning === null)),
    });
  }
  return out;
}

/** Powers in the second list that go beyond the first: new ones, and ones whose limit differs or is gone. */
function gained(from: readonly string[], to: readonly string[]): string[] {
  const had = new Map(powersOf(fromLines(from)).map((p) => [p.id, p.limit]));
  return powersOf(fromLines(to)).filter((p) => !had.has(p.id) || (had.get(p.id) !== undefined && had.get(p.id) !== p.limit)).map(powerLabel);
}

const worstFirst = (calls: CallChange[]): CallChange[] => {
  const rank = { send: 0, destroy: 1, unknown: 2, operate: 3 };
  return calls.sort((a, b) => rank[a.kind] - rank[b.kind] || (a.call < b.call ? -1 : 1));
};

function partWasRead(key: string, r: Report): boolean {
  const parts: Record<string, Check<unknown>> = {
    delegate: r.delegates, indirect: r.indirectDelegates, announcement: r.announcements, order: r.standingOrders, "wallet-swap": r.walletSwap,
    hotkey: r.hotkeys, child: r.childHotkeys, "pending-children": r.pendingChildHotkeys, "auto-stake": r.autoStake,
  };
  return parts[key.split("/")[0]!]?.ok ?? true;
}
