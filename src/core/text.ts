import type { CallChange, Comparison, RuleChange } from "./compare.ts";
import { announcementText, leadOf, waitText } from "./findings.ts";
import type { Check, Permissions, Report } from "./types.ts";

const ADDRESS = /\b5[1-9A-HJ-NP-Za-km-z]{47}\b/g;

/** Shortens every address, for logs that other people can read. */
export const mask = (text: string): string => text.replace(ADDRESS, (a) => `${a.slice(0, 4)}…${a.slice(-4)}`);

/** Replaces characters that could move the cursor, recolour or reorder what a terminal shows. A node chooses some of the text. */
export const printable = (text: string): string => text.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, "\ufffd");

function section<T>(title: string, check: Check<T[]>, none: string, line: (x: T) => string[]): string[] {
  const body = !check.ok ? [`  Could not check: ${check.reason}`] : check.value.length ? check.value.flatMap(line) : [`  ${none}`];
  return ["", title, ...body];
}

const powerLines = (p: Permissions) => [
  ...(p.fullControl ? ["      FULL CONTROL OF THIS WALLET. In detail:"] : []),
  ...p.powers.map((x) => `      ${x.label}${x.limit ? ` (${x.limit})` : ""}`),
];

const delayText = (blocks: number) => (blocks ? `must wait ${waitText(blocks)}` : "no delay");

export function reportText(r: Report): string {
  const lead = leadOf(r);
  const out = [
    ...(lead ? [lead.title.toUpperCase(), `  ${lead.detail}`, ""] : []),
    `${r.account.ok && r.account.value.hotkeyOwnedBy ? "Hotkey " : "Wallet "}  ${r.address}`,
    `Network  ${r.network.name}, runtime ${r.network.runtimeVersion}`,
    `Block    ${r.block.number}${r.block.time ? ` (${r.block.time})` : ""}${r.block.ageSeconds === null ? ", age unknown" : ""}`,
    r.account.ok ? `Balance  ${r.account.value.freeTao} TAO free, ${r.account.value.reservedTao} TAO reserved` : `Balance  could not check: ${r.account.reason}`,
  ];

  const warnings = r.findings.filter((f) => f.level === "warning");
  const cautions = r.findings.filter((f) => f.level === "caution");
  const notes = r.findings.filter((f) => f.level === "note" && f !== lead);
  for (const [title, list] of [["WARNINGS", warnings], ["CAUTIONS", cautions], ["NOTES", notes]] as const) {
    if (list.length) out.push("", title, ...list.flatMap((f) => [`  - ${f.title}${f.about ? `: ${f.about}` : ""}${f.role ? ` (${f.role})` : ""}`, `    ${f.detail}`]));
  }
  // After a leading note, "nothing found" would read as good news about the wrong address.
  if (!warnings.length && !cautions.length && (!lead || r.couldNotCheck.length)) {
    out.push("", r.couldNotCheck.length ? "No warning in the parts that could be read, but some parts could not be read." : "None of the risks this tool checks for was found. That is not proof that the wallet is secure.");
  }
  if (r.couldNotCheck.length) out.push("", "COULD NOT CHECK", ...r.couldNotCheck.map((x) => `  - ${x}`));

  out.push(
    ...section("Who can act for this wallet", r.delegates, "No delegates at this block.", (d) => [
      `  ${d.address}  ${d.type}, ${delayText(d.delayBlocks)}`,
      ...(d.permissions.ok ? powerLines(d.permissions.value) : [`      Could not check: ${d.permissions.reason}`]),
    ]),
    ...section("Who can act through a delegate", r.indirectDelegates, "Nobody, one step away.", (d) => [
      `  ${d.address}  ${d.type}, through ${d.through} (${d.throughType}), ${delayText(d.delayBlocks)}`,
      ...powerLines(d.permissions),
    ]),
    ...section("Announced actions", r.announcements, "None from the current delegates.", (a) => [
      `  ${a.delegate}  ${a.callHash}`,
      `      ${announcementText(a, r.block.number)}`,
    ]),
    ...section("Standing limit orders", r.standingOrders, "None approved on the chain.", (o) => [`  ${o.id}  ${o.state}, until ${o.expiresAt}`]),
    "", "Pending wallet swap",
    r.walletSwap.ok ? `  ${r.walletSwap.value ? "Yes, see the warning above." : "None. New swaps happen at once, so there is no early sign of one."}` : `  Could not check: ${r.walletSwap.reason}`,
    ...section("Hotkeys owned", r.hotkeys, "None.", (h) => [`  ${h}`]),
    ...section("Child hotkeys", r.childHotkeys, "None.", (c) => [`  Subnet ${c.subnet}: ${c.hotkey} gives ${c.sharePercent}% to ${c.child}`]),
    ...section("Child hotkey changes on the way", r.pendingChildHotkeys, "None.", (p) => [
      `  Subnet ${p.subnet}, from block ${p.activeFrom}: ${p.hotkey} ${p.children.length ? `gives ${p.children.map((c) => `${c.sharePercent}% to ${c.child}`).join(", ")}` : "removes all children"}`,
    ]),
    ...section("Auto-stake", r.autoStake, "Not set.", (a) => [`  Subnet ${a.subnet}: ${a.hotkey}`]),
    ...section("Where stake sits", r.stake, "No stake.", (s) => [
      `  Subnet ${s.subnet}: ${s.amount} ${s.subnet === 0 ? "TAO" : "alpha"} on ${s.hotkey}`,
    ]),
    "", "WHAT THIS CANNOT TELL YOU", ...r.limits.map((x) => `  - ${x}`),
  );
  return out.join("\n");
}

function callLines(mark: string, calls: CallChange[]): string[] {
  const width = Math.max(...calls.map((c) => c.call.length));
  return calls.map((c) => `    ${mark} ${c.call.padEnd(width)}  ${c.meaning ?? "This tool has no plain words for this call. Look it up."}${c.limit ? ` (${c.limit})` : ""}`);
}

/** The story a reader needs: what was approved, and what the chain now adds to it or takes away. */
function ruleChangeText(x: RuleChange, c: Comparison): string[] {
  const title = `THE CHAIN CHANGED THE ${x.permission} PERMISSION (runtime ${c.savedAt.runtimeVersion} to ${c.checkedAt.runtimeVersion})`;
  if (x.fullControl) {
    return ["", title, `  This is full control, which covers every call. ${x.added.length} calls were added and ${x.removed.length} removed. Nothing new to decide. Use --json for the list.`];
  }
  return [
    "", title,
    "  Nobody signed anything in your wallet. This permission was already given:",
    ...x.heldBy.map((h) => `    ${h}`),
    "  When you saved it, it could:",
    ...(x.approved.length ? x.approved : ["Nothing this tool has plain words for"]).map((p) => `      ${p}`),
    ...(x.added.length ? ["  It can now also make these calls:", ...callLines("+", x.added)] : []),
    ...(x.removed.length ? ["  It can no longer make these calls:", ...callLines("-", x.removed)] : []),
    ...(x.newPowers.length ? [`  NEW POWER: ${x.newPowers.join("; ")}.`] : []),
    ...(x.lostPowers.length ? [`  Power taken away: ${x.lostPowers.join("; ")}.`] : []),
    ...(x.matters ? [] : ["  This gives no new kind of power, so it does not fail the check."]),
  ];
}

export function comparisonText(c: Comparison): string {
  const head = {
    unchanged: c.ruleChanges.length ? "No permission gained or lost a power. The chain changed some call lists, shown below." : "Permissions have not changed.",
    changed: c.changes.length ? "PERMISSIONS HAVE CHANGED." : "THE CHAIN CHANGED WHAT A DELEGATE OF THIS WALLET MAY DO.",
    incomplete: "Could not finish the check. Do not treat this as unchanged.",
  }[c.result];
  return [
    head,
    `Wallet   ${c.address}`,
    `Saved    block ${c.savedAt.block}, runtime ${c.savedAt.runtimeVersion}`,
    `Checked  block ${c.checkedAt.block}, runtime ${c.checkedAt.runtimeVersion}`,
    ...(c.changes.length ? ["", "CHANGES"] : []),
    ...c.changes.flatMap((x) => [`  ${x.kind.toUpperCase()}: ${x.about}`, ...(x.before ? [`      was: ${x.before}`] : []), ...(x.after ? [`      now: ${x.after}`] : [])]),
    ...c.ruleChanges.flatMap((x) => ruleChangeText(x, c)),
    ...(c.notices.length ? ["", "NOTICES", ...c.notices.map((x) => `  - ${x}`)] : []),
    ...(c.couldNotCheck.length ? ["", "COULD NOT CHECK", ...c.couldNotCheck.map((x) => `  - ${x}`)] : []),
  ].join("\n");
}
