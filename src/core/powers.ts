import { asText } from "./chain.ts";
import type { Check, Permissions, Power } from "./types.ts";

/** Calls one proxy type may make. The value is a plain limit such as "under 0.5 TAO", or null. */
export type CallList = ReadonlyMap<string, string | null>;

/** The proxy type that has full control. The proxy pallet treats every other type as restricted. */
export const FULL_CONTROL = "Any";

/**
 * Calls that the proxy pallet itself refuses to every type except Any, even when
 * the type's published filter lists them. Source: `do_proxy` in pallets/proxy/src/lib.rs.
 */
const BLOCKED_UNLESS_FULL = new Set([
  "Proxy.remove_proxies",
  "Proxy.kill_pure",
  "Proxy.kill_safe_pure",
  "Proxy.announce",
  "Proxy.set_real_pays_fee",
]);

/** The call a delegate needs in order to act through a wallet that is itself a delegate. */
const ACT_AS_DELEGATE = "Proxy.proxy";

type Rule = {
  id: string;
  /** Must be true for every call below it, except those in `exact`. */
  label: string;
  kind: Power["kind"];
  calls: string[];
  /** Calls that need words of their own. They stay in this rule, so the change check decides as before. */
  exact?: Record<string, string>;
  /** Also covers every call of this pallet. */
  pallet?: string;
};
const sub = (...names: string[]) => names.map((n) => `SubtensorModule.${n}`);

/** What a permitted call means in plain words. Calls not listed here are still counted and compared. */
export const RULES: readonly Rule[] = [
  { id: "send-tao", kind: "send", label: "Send TAO to anyone", calls: ["Balances.transfer_keep_alive", "Balances.transfer_allow_death", "Balances.transfer_all", "EVM.deposit"] },
  { id: "send-stake", kind: "send", label: "Send stake to another wallet", calls: sub("transfer_stake", "transfer_stake_and_hotkey") },
  { id: "move-wallet", kind: "send", label: "Move the whole wallet to a new key", calls: sub("swap_coldkey", "swap_coldkey_announced") },
  { id: "send-gamma", kind: "send", label: "Send gamma credits to another wallet", calls: sub("transfer_gamma") },
  { id: "run-evm", kind: "send", label: "Run Ethereum contracts with this wallet's TAO", calls: ["EVM.call", "EVM.create", "EVM.create2"] },
  { id: "crowdloan", kind: "send", label: "Put TAO into crowdloans, or finish one this wallet created", calls: ["Crowdloan.create", "Crowdloan.contribute", "Crowdloan.finalize"] },
  { id: "approve-orders", kind: "destroy", label: "Approve standing limit orders", calls: ["LimitOrders.authorize_order"] },
  { id: "burn-stake", kind: "destroy", label: "Burn or recycle stake for good", calls: sub("burn_alpha", "recycle_alpha", "add_stake_burn"),
    exact: { "SubtensorModule.add_stake_burn": "Spend TAO on new stake and burn it for good" } },
  { id: "burn-tao", kind: "destroy", label: "Burn TAO for good", calls: ["Balances.burn"] },
  { id: "create-subnet", kind: "destroy", label: "Spend TAO or crowdloan money to create a subnet", calls: sub("register_network", "register_network_with_identity", "register_leased_network") },
  { id: "register-miner", kind: "destroy", label: "Spend TAO to register a miner", calls: sub("burned_register", "register", "register_limit") },
  { id: "register-root", kind: "destroy", label: "Spend TAO to register on the root network", calls: sub("root_register") },
  { id: "pay-commitment", kind: "destroy", label: "Pay to publish a miner's commitment", calls: ["Commitments.set_commitment_to"] },
  { id: "lend", kind: "destroy", label: "Open loans that put TAO or stake at risk", calls: ["Lending.open_short", "Lending.open_short_with_root_stake", "Lending.open_long", "Lending.open_buy_long"] },
  { id: "run-contracts", kind: "destroy", label: "Run smart contracts that can spend TAO", calls: ["Contracts.call", "Contracts.instantiate", "Contracts.instantiate_with_code", "Contracts.call_old_weight", "Contracts.instantiate_old_weight", "Contracts.instantiate_with_code_old_weight"] },
  { id: "buy-gamma", kind: "destroy", label: "Burn TAO or stake for gamma credits", calls: sub("mint_gamma", "mint_gamma_with_stake") },
  { id: "assign-gamma", kind: "destroy", label: "Choose which hotkey may spend gamma credits, and how much", calls: sub("deposit_gamma", "withdraw_gamma", "move_gamma", "set_gamma_deposit_daily_spend_cap") },
  { id: "spend-gamma", kind: "destroy", label: "Spend gamma credits", calls: sub("spend_gamma") },
  { id: "manage-all-delegates", kind: "operate", label: "Remove every delegate, or close a keyless account", calls: ["Proxy.remove_proxies", "Proxy.kill_pure", "Proxy.kill_safe_pure"] },
  { id: "manage-delegates", kind: "operate", label: "Add or remove delegates (only as strong as itself or weaker)", calls: ["Proxy.add_proxy", "Proxy.remove_proxy"] },
  { id: "trade-stake", kind: "operate", label: "Add, remove and move stake, also in validator baskets", calls: sub("add_stake", "add_stake_limit", "remove_stake", "remove_stake_limit", "remove_stake_full_limit", "unstake_all", "unstake_all_alpha", "move_stake", "move_stake_limit", "swap_stake", "swap_stake_limit", "stake_into_basket", "redeem_basket") },
  { id: "lock-stake", kind: "operate", label: "Lock stake so it cannot be freely sold, or change such a lock", calls: sub("lock_stake", "move_lock", "set_perpetual_lock", "add_stake_and_lock"),
    exact: { "SubtensorModule.add_stake_and_lock": "Spend TAO on new stake and lock it, so it cannot be freely sold" } },
  { id: "lock-collateral", kind: "operate", label: "Lock stake or TAO as a miner's collateral, or set its minimum", calls: sub("add_collateral", "set_min_collateral") },
  { id: "claim-root", kind: "operate", label: "Claim root rewards", calls: sub("claim_root", "claim_root_with_hotkey") },
  { id: "trade-basket", kind: "operate", label: "Trade a validator's basket", calls: sub("swap_basket", "swap_basket_many") },
  { id: "replace-hotkey", kind: "operate", label: "Replace a hotkey", calls: sub("swap_hotkey", "swap_hotkey_v2") },
  { id: "set-child-hotkeys", kind: "operate", label: "Give a hotkey's stake weight to child hotkeys, or set the child hotkey fee", calls: sub("set_children", "set_childkey_take") },
  { id: "set-weights", kind: "operate", label: "Set validator weights", calls: sub("set_weights", "set_mechanism_weights", "batch_set_weights", "commit_weights", "batch_commit_weights", "commit_mechanism_weights", "commit_crv3_mechanism_weights", "commit_timelocked_weights", "commit_timelocked_mechanism_weights", "set_mechanism_weights_for", "commit_mechanism_weights_for", "commit_timelocked_mechanism_weights_for") },
  { id: "share-weights", kind: "operate", label: "Let another key set validator weights", calls: sub("set_mech_weight_delegate") },
  { id: "serve", kind: "operate", label: "Change where a miner or validator is reached", calls: sub("serve_axon", "serve_axon_tls", "serve_prometheus") },
  { id: "link-evm-key", kind: "operate", label: "Change the Ethereum address linked to a miner", calls: sub("associate_evm_key") },
  { id: "subnet-settings", kind: "operate", label: "Change subnet settings and public details, if this wallet owns a subnet", calls: sub("set_subnet_identity", "update_symbol", "subnet_owner_remark"), pallet: "AdminUtils" },
  { id: "reward-settings", kind: "operate", label: "Change auto-stake or a validator's fee", calls: sub("set_coldkey_auto_stake_hotkey", "increase_take", "decrease_take") },
  // The encrypted text is a complete transaction with a signature of its own, so this adds no power over the wallet.
  { id: "send-encrypted", kind: "operate", label: "Submit an encrypted transaction (it needs its own signature)", calls: ["MevShield.submit_encrypted"] },
  { id: "use-multisig", kind: "operate", label: "Act in multisigs this wallet belongs to", calls: ["Multisig.as_multi", "Multisig.as_multi_threshold_1", "Multisig.as_multi_safe", "Multisig.as_multi_threshold_1_safe"] },
  { id: "use-sudo", kind: "operate", label: "Use the chain's admin powers, if this wallet holds them", calls: ["Sudo.sudo", "Sudo.sudo_as", "Sudo.sudo_unchecked_weight", "Sudo.set_key"] },
];

const RULE_OF = new Map(RULES.flatMap((rule) => rule.calls.map((call) => [call, rule] as const)));

/** The rule that explains one call in plain words, if this tool has one. */
export const ruleFor = (call: string): Rule | undefined => RULE_OF.get(call) ?? RULES.find((rule) => rule.pallet === call.split(".")[0]);

/** One call in plain words, or null if this tool has none. */
export function meaningOf(call: string): string | null {
  const rule = ruleFor(call);
  return rule ? rule.exact?.[call] ?? rule.label : null;
}

/** Names only what the held calls can do, so one call never borrows the words of another. */
function labelOf(rule: Rule, held: readonly string[]): string {
  const own = Object.entries(rule.exact ?? {}).filter(([call]) => held.includes(call)).map(([, words]) => words);
  const all = held.length > own.length ? [rule.label, ...own] : own;
  return all.map((x, i) => (i ? x[0]!.toLowerCase() + x.slice(1) : x)).join("; ");
}

export function powersOf(calls: CallList): Power[] {
  return RULES.flatMap((rule): Power[] => {
    const held = [...calls.keys()].filter((c) => ruleFor(c) === rule);
    if (!held.length) return [];
    const limits = held.map((c) => calls.get(c) ?? null);
    const power: Power = { id: rule.id, label: labelOf(rule, held), kind: rule.kind };
    // One call without a limit makes the whole power unlimited.
    if (limits.every((l) => l !== null)) power.limit = [...new Set(limits)].join(" or ");
    return [power];
  });
}

/** Full control is judged from the call list: everything the chain's widest type may do, including moving the wallet. */
export function describe(calls: CallList, widest?: CallList): Permissions {
  const fullControl = widest !== undefined && calls.has("SubtensorModule.swap_coldkey")
    && [...widest.keys()].every((c) => BLOCKED_UNLESS_FULL.has(c) || calls.get(c) === null);
  return { powers: powersOf(calls), callCount: calls.size, fullControl };
}

/** Call lists are saved as plain lines, one call each, so that a person can read a change to the file. */
export const toLines = (calls: CallList): string[] => [...calls].map(([call, limit]) => (limit === null ? call : `${call} (${limit})`)).sort();

export const fromLines = (lines: readonly string[]): CallList =>
  new Map(lines.map((line) => {
    const cut = line.indexOf(" (");
    return cut < 0 ? [line, null] : [line.slice(0, cut), line.slice(cut + 2, -1)];
  }));

/** What someone can do when every call must pass two permissions, as the chain requires for a chain of delegates. */
export function through(outer: CallList, inner: CallList): CallList | null {
  if (!outer.has(ACT_AS_DELEGATE)) return null;
  const both = new Map<string, string | null>();
  for (const [call, limit] of inner) {
    if (!outer.has(call)) continue;
    const limits = [outer.get(call), limit].filter((l) => l != null);
    both.set(call, limits.length ? [...new Set(limits)].join(" and ") : null);
  }
  return both.size ? both : null;
}

interface RawFilter {
  name: unknown;
  filter_mode: { type: string; value?: { pallet_name: unknown; call_name: unknown; constraint?: { type: string; value: Record<string, unknown> } }[] };
}

function limitText(constraint: { type: string; value: Record<string, unknown> } | undefined): string | null {
  if (!constraint) return null;
  if (constraint.type === "ParamLessThan") {
    const unit = asText(constraint.value["param_name"]).includes("alpha") ? "alpha" : "TAO";
    return `under ${Number(constraint.value["limit"]) / 1e9} ${unit} per call`;
  }
  if (constraint.type === "NestedCallMustBe") return `only to run ${asText(constraint.value["pallet_name"])}.${asText(constraint.value["call_name"])}`;
  return `only in a special form this tool does not know: ${constraint.type}`;
}

/** Turns the runtime's own answer into call lists, keyed by proxy type name. */
export function readFilters(raw: unknown): Map<string, CallList> {
  const out = new Map<string, CallList>();
  for (const f of raw as RawFilter[]) {
    const name = asText(f.name);
    // "Allow" is the only mode this tool understands. Other modes stay unknown rather than guessed.
    if (f.filter_mode.type !== "Allow" || !Array.isArray(f.filter_mode.value)) continue;
    const calls = new Map<string, string | null>();
    for (const c of f.filter_mode.value) {
      const call = `${asText(c.pallet_name)}.${asText(c.call_name)}`;
      if (name !== FULL_CONTROL && BLOCKED_UNLESS_FULL.has(call)) continue;
      calls.set(call, limitText(c.constraint));
    }
    out.set(name, calls);
  }
  if (!out.size) throw new Error("the chain returned no permission rules");
  return out;
}

export function permissionsOf(type: string, filters: Check<Map<string, CallList>>): Check<Permissions> {
  if (!filters.ok) return filters;
  const calls = filters.value.get(type);
  if (!calls) return { ok: false, reason: `unknown permission type "${type}": the chain does not describe it in a form this tool understands` };
  return { ok: true, value: describe(calls, filters.value.get(FULL_CONTROL)) };
}
