import type { Facts } from "./read.ts";
import type { Announcement, Finding, Permissions, Report } from "./types.ts";

const SECONDS_PER_BLOCK = 12;

export function waitText(blocks: number): string {
  const minutes = (blocks * SECONDS_PER_BLOCK) / 60;
  const about = minutes < 90 ? `${Math.max(1, Math.round(minutes))} minutes` : minutes < 2880 ? `${Math.round(minutes / 60)} hours` : `${Math.round(minutes / 1440)} days`;
  return `${blocks} blocks, about ${about}`;
}

/** When an announced action can run. A delegate with several permissions gets one answer for each, never only the latest. */
export function announcementText(a: Announcement, now: number): string {
  if (a.readyAt === null) return "It is older than the chain's cut-off, so it can never run.";
  const when = (at: number) => (at <= now ? "now" : `from block ${at}, in ${waitText(at - now)}`);
  const times = [...new Set(a.readyFor.map((x) => when(x.readyAt)))];
  if (times.length === 1) return `It can run ${times[0]}.`;
  return `When it can run depends on the hidden action: ${times.map((t) => `${t} if ${[...new Set(a.readyFor.filter((x) => when(x.readyAt) === t).map((x) => x.type))].join(" or ")} allows it`).join("; ")}.`;
}

const lower = (s: string) => s[0]!.toLowerCase() + s.slice(1);
const listPowers = (p: Permissions, kind: string) =>
  p.powers.filter((x) => x.kind === kind).map((x) => lower(x.label) + (x.limit ? ` (${x.limit}, any number of calls)` : "")).join("; ");

/** What a delegate's power means for the owner. Judged from the live call list, never from the type's name. */
function judge(p: Permissions, delayBlocks: number): Pick<Finding, "id" | "level" | "title" | "detail"> {
  const send = listPowers(p, "send");
  const destroy = listPowers(p, "destroy");
  const wait = delayBlocks > 0 ? ` It must first announce each action and wait ${waitText(delayBlocks)}.` : "";
  const level = delayBlocks > 0 ? "note" : "warning";
  const when = delayBlocks > 0 ? "after a delay" : "right now";
  if (p.fullControl) {
    return {
      id: "full-control", level, title: `Full control of this wallet ${when}`,
      detail: `It can do everything the chain lets a delegate do: send all funds, move the wallet to a new key, burn stake, and add or remove other delegates.${wait} If you do not recognise it, remove it.`,
    };
  }
  if (send) {
    return {
      id: "can-send", level, title: `Can take value out of this wallet ${when}`,
      detail: `It can ${send}.${destroy ? ` It can also ${destroy}.` : ""}${wait} If you do not recognise it, remove it.`,
    };
  }
  if (destroy) {
    return {
      id: "can-destroy", level, title: `Cannot send funds away, but can spend or destroy them ${when}`,
      detail: `It can ${destroy}.${wait} If you do not recognise it, remove it.`,
    };
  }
  if (p.powers.some((x) => x.id === "trade-stake")) {
    return {
      id: "can-trade", level: delayBlocks > 0 ? "note" : "caution", title: `Can trade your stake ${when}, but not send it away`,
      detail: `This is the usual permission for a staking service. The chain does not make it set a price limit, so one large trade on a small subnet can lose most of the value traded.${wait} Keep it only if you trust whoever trades.`,
    };
  }
  if (!p.powers.length) {
    return { id: "no-known-power", level: "note", title: "Has no power this tool recognises", detail: `The chain allows this type ${p.callCount} calls. None of them is one this tool explains.` };
  }
  return { id: "can-operate", level: "note", title: "Has a limited operating role", detail: `It can: ${p.powers.map((x) => lower(x.label)).join("; ")}.${wait}` };
}

export function findingsFor(f: Facts, now: number): Finding[] {
  const out: Finding[] = [];
  const add = (level: Finding["level"], id: string, title: string, detail: string, about?: string, role?: string) =>
    out.push({ id, level, title, detail, ...(about ? { about } : {}), ...(role ? { role } : {}) });

  const feeNoted = new Set<string>();
  for (const d of f.delegates.ok ? f.delegates.value : []) {
    if (d.permissions.ok) out.push({ ...judge(d.permissions.value, d.delayBlocks), about: d.address, role: d.type });
    else add("warning", "unknown-power", `Has a ${d.type} permission that could not be checked`, `What it can do is unknown: ${d.permissions.reason}. Treat it as able to do anything until you know more.`, d.address, d.type);
    if (d.walletPaysFees.ok && d.walletPaysFees.value && !feeNoted.has(d.address)) {
      feeNoted.add(d.address);
      add("note", "pays-fees", "This wallet has agreed to pay this delegate's fees", "Each action the delegate takes without a delay costs this wallet a transaction fee. Announced actions are not covered.", d.address);
    }
  }
  for (const d of f.indirectDelegates.ok ? f.indirectDelegates.value : []) {
    const j = judge(d.permissions, d.delayBlocks);
    add(j.level, `indirect-${j.id}`, `Through another delegate: ${lower(j.title)}`, `It acts for ${d.through}, which is a delegate of this wallet. ${j.detail.replace(" If you do not recognise it, remove it.", " To stop it, remove the delegate in the middle.")}`, d.address, `${d.type}, then ${d.throughType}`);
  }
  for (const a of f.announcements.ok ? f.announcements.value : []) {
    if (a.state === "ready" || a.state === "waiting") {
      add("warning", "announced-action", "Has announced an action for this wallet", `${announcementText(a, now)} Only its fingerprint is public: ${a.callHash}. If you did not expect it, reject it.`, a.delegate);
    } else {
      add("note", "dead-announcement", "Left behind an announcement that cannot run", "It is older than the chain's cut-off, so it can be ignored.", a.delegate);
    }
  }
  const open = f.standingOrders.ok ? f.standingOrders.value.filter((o) => o.state === "open" || o.state === "partly-filled") : [];
  if (open.length) {
    add("note", "standing-orders", `Has ${open.length} standing limit order${open.length > 1 ? "s" : ""}`, "Approved orders can trade this wallet's TAO or stake later without a new signature. The chain stores only their fingerprints. Cancel any you do not recognise.");
  }
  const swap = f.walletSwap.ok ? f.walletSwap.value : null;
  if (swap) {
    const detail = swap.recoveryLocked
      ? "The chain's admin cleared a dispute but kept the wallet locked."
      : swap.disputedAt
        ? `The swap was disputed at block ${swap.disputedAt}, so the wallet is frozen until the dispute is settled.`
        : swap.executableAt !== null && swap.executableAt <= now
          ? "The swap can be completed now. Most other actions are blocked until it is completed or cleared."
          : `The swap can be completed from block ${swap.executableAt}. Most other actions are blocked until then.`;
    // The chain accepts a dispute only while a swap is announced and not yet disputed.
    const advice = swap.disputedAt === null && !swap.recoveryLocked ? " If you did not start it, dispute it." : "";
    add("warning", "wallet-swap", "Has a pending move to a new key", detail + advice);
  }
  if (f.account.ok) {
    const a = f.account.value;
    if (a.hotkeyOwnedBy) add("note", "is-hotkey", "This is a hotkey, check the wallet that owns it", `It is owned by the wallet ${a.hotkeyOwnedBy}. The funds, and the delegates that matter most, belong to that address.`);
    // A hotkey often has no account of its own, which is normal.
    if (!a.exists && !a.hotkeyOwnedBy) add("note", "not-on-chain", "The chain has no account for this address", "Check that you copied the whole address and chose the right network.");
    else if (a.transactionsSigned === 0 && f.delegates.ok && f.delegates.value.length) {
      add("note", "probably-keyless", "This account has never signed a transaction", "It is probably a keyless account that works only through its delegates. In that case, removing them all would lock it for ever.");
    }
  }
  const rank = { warning: 0, caution: 1, note: 2 };
  return out.sort((x, y) => rank[x.level] - rank[y.level]);
}

/** The note that must come before any other result, because without it the result would be about the wrong address. */
export function leadOf(r: Report): Finding | null {
  const note = (id: string) => r.findings.find((f) => f.id === id) ?? null;
  const empty = [r.delegates, r.hotkeys, r.stake].every((c) => c.ok && !c.value.length);
  return note("is-hotkey") ?? (empty ? note("not-on-chain") : null);
}
