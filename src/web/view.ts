import { announcementText, leadOf, waitText } from "../core/findings.ts";
import type { Check, Finding, Permissions, Power, Report } from "../core/types.ts";

/** A plain description of one element. Text is always set as text, so chain data can never become markup. */
export interface El {
  tag: string;
  attrs?: Record<string, string>;
  children: (El | string)[];
}

type Child = El | string | false | null | undefined;
export const h = (tag: string, attrs: Record<string, string> | null, ...children: Child[]): El => ({
  tag, ...(attrs ? { attrs } : {}), children: children.filter((c): c is El | string => Boolean(c)),
});

/** All the text of an element, for tests. */
export const textOf = (e: El | string): string => (typeof e === "string" ? e : e.children.map(textOf).join(" "));

const address = (a: string) => h("code", { class: "address" }, a);
const failed = (reason: string) => h("p", { class: "unknown" }, `Could not check: ${reason}.`);
const wait = (blocks: number) => (blocks ? `Must wait ${waitText(blocks)}` : "No delay");

function list<T>(check: Check<T[]>, none: string, item: (x: T) => El): El {
  if (!check.ok) return failed(check.reason);
  if (!check.value.length) return h("p", { class: "none" }, none);
  return h("ul", { class: "rows" }, ...check.value.map(item));
}

const powers = (ps: Power[]) =>
  ps.length
    ? h("ul", { class: "powers" }, ...ps.map((p) => h("li", { class: p.kind }, p.label, p.limit && h("span", { class: "limit" }, ` ${p.limit}`))))
    : h("p", { class: "none" }, "No power this tool recognises.");

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Full control is said first. Its long list is there for those who want it. */
const allowed = (p: Permissions) =>
  p.fullControl
    ? h("div", { class: "full" }, h("p", null, "Full control of this wallet"), h("details", null, h("summary", null, `Show the ${p.powers.length} powers this includes`), powers(p.powers)))
    : powers(p.powers);

const finding = (f: Finding) =>
  h("li", { class: f.level },
    h("h3", null, f.title),
    f.about && h("p", { class: "about" }, address(f.about), f.role && h("span", { class: "tag" }, f.role)),
    h("p", null, f.detail));

/** A group that starts closed, unless part of it could not be read. */
const more = (title: string, check: Check<unknown[]>, body: El) =>
  h("details", check.ok ? null : { open: "" }, h("summary", null, title, h("span", { class: "count" }, check.ok ? String(check.value.length) : "could not check")), body);

export function reportView(r: Report): El {
  const lead = leadOf(r);
  const warnings = r.findings.filter((f) => f.level === "warning");
  const notes = r.findings.filter((f) => f.level === "note" && f !== lead);
  const cautions = r.findings.filter((f) => f.level === "caution");
  const things = `${plural(warnings.length, "thing")} to look at`;
  const headline = lead ? lead.title : warnings.length
    ? things
    : r.couldNotCheck.length ? "Some parts could not be read" : cautions.length ? `No warning, but ${plural(cautions.length, "caution")}` : "No warning at this block";
  const meaning = lead ? lead.detail + (warnings.length ? ` This address itself also has ${things}.` : r.couldNotCheck.length ? " Some parts could not be read." : "") : warnings.length
    ? "Check that you recognise each address below."
    : r.couldNotCheck.length
      ? "Do not read this as good news. Try again in a moment."
      : cautions.length ? "A trading permission can lose value even though it cannot send it away."
      : "None of the risks this tool checks for was found. That is not proof that the wallet is secure.";

  return h("div", null,
    h("section", { class: "summary" },
      h("h2", { id: "result", tabindex: "-1" }, headline),
      h("p", null, meaning),
      h("p", { class: "always" }, "Public data cannot show whether someone has a copy of your key, or who is behind an address. ", h("a", { href: "#limits-title" }, "See all limits")),
      address(r.address),
      h("p", { class: "meta" }, `Block ${r.block.number}${r.block.time ? `, ${r.block.time.replace("T", " ").replace(/\.\d+Z$/, " UTC")}` : ""}. ${r.network.name === "finney" ? "Main network" : r.network.name === "test" ? "Test network" : "Unknown network"}. `,
        r.account.ok ? `${r.account.value.freeTao} TAO free, ${r.account.value.reservedTao} reserved.` : "Balance could not be checked."),
    ),
    r.couldNotCheck.length > 0 && h("section", { class: "missing" }, h("h2", null, "Could not check"), h("ul", null, ...r.couldNotCheck.map((x) => h("li", null, x)))),
    warnings.length > 0 && h("section", null, h("h2", null, "Warnings"), h("ul", { class: "findings" }, ...warnings.map(finding))),
    cautions.length > 0 && h("section", null, h("h2", null, "Cautions"), h("ul", { class: "findings" }, ...cautions.map(finding))),
    h("section", null, h("h2", null, "Who can act for this wallet"),
      list(r.delegates, "No delegates at this block. Anyone who holds the wallet's key can still do everything.", (d) =>
        h("li", null,
          address(d.address),
          h("p", { class: "terms" }, h("span", { class: "tag" }, d.type), wait(d.delayBlocks)),
          d.permissions.ok ? allowed(d.permissions.value) : failed(d.permissions.reason)))),
    h("section", null, h("h2", null, "Who can act through a delegate"),
      list(r.indirectDelegates, "Nobody, one step away.", (d) =>
        h("li", null,
          address(d.address),
          h("p", { class: "terms" }, h("span", { class: "tag" }, `${d.type}, then ${d.throughType}`), wait(d.delayBlocks)),
          h("p", null, "Through ", address(d.through)),
          allowed(d.permissions)))),
    notes.length > 0 && h("section", null, h("h2", null, "Notes"), h("ul", { class: "findings" }, ...notes.map(finding))),
    h("section", null, h("h2", null, "Everything else that was read"),
      more("Announced actions", r.announcements, list(r.announcements, "None from the current delegates.", (a) =>
        h("li", null, address(a.delegate), h("p", null, announcementText(a, r.block.number)), h("code", null, a.callHash)))),
      more("Standing limit orders", r.standingOrders, list(r.standingOrders, "None approved on the chain.", (o) =>
        h("li", null, h("p", null, `${{ open: "Open", "partly-filled": "Partly filled", finished: "Finished", expired: "Expired" }[o.state]}, until ${o.expiresAt.slice(0, 10)}.`), h("code", null, o.id)))),
      more("Pending wallet swap", r.walletSwap.ok ? { ok: true, value: r.walletSwap.value ? [1] : [] } : r.walletSwap,
        r.walletSwap.ok ? h("p", null, r.walletSwap.value ? "Yes. See the warning above." : "None. New swaps happen at once, so there is no early sign of one.") : failed(r.walletSwap.reason)),
      more("Hotkeys owned", r.hotkeys, list(r.hotkeys, "None.", (k) => h("li", null, address(k)))),
      more("Child hotkeys", r.childHotkeys, list(r.childHotkeys, "None.", (c) =>
        h("li", null, h("p", null, `Subnet ${c.subnet}: ${c.sharePercent}% goes to`), address(c.child), h("p", null, "from ", address(c.hotkey))))),
      more("Child hotkey changes on the way", r.pendingChildHotkeys, list(r.pendingChildHotkeys, "None.", (p) =>
        h("li", null, h("p", null, `Subnet ${p.subnet}, from block ${p.activeFrom}, for`), address(p.hotkey),
          ...(p.children.length ? p.children.map((c) => h("p", null, `${c.sharePercent}% to `, address(c.child))) : [h("p", null, "All children are removed.")])))),
      more("Auto-stake", r.autoStake, list(r.autoStake, "Not set.", (a) => h("li", null, h("p", null, `Subnet ${a.subnet}`), address(a.hotkey)))),
      more("Where stake sits", r.stake, list(r.stake, "No stake.", (s) =>
        h("li", null, h("p", null, `Subnet ${s.subnet}: ${s.amount} ${s.subnet === 0 ? "TAO" : "alpha"}`), address(s.hotkey)))),
    ),
  );
}

export const errorView = (message: string): El =>
  h("section", { class: "missing" }, h("h2", { id: "result", tabindex: "-1" }, "The wallet could not be checked"), h("p", null, message), h("p", null, "Nothing is known about this wallet yet. Try again in a moment."));
