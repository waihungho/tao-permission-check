/** A read that worked, or the reason it did not. An empty value is never used for a failed read. */
export type Check<T> = { ok: true; value: T } | { ok: false; reason: string };

/** "warning": value can leave or be destroyed, or something is about to happen. "caution": value can be lost by bad use of an ordinary role. */
export type Level = "warning" | "caution" | "note";

export interface Power {
  id: string;
  label: string;
  /** "send": value can leave the wallet. "destroy": value can be spent or burned. "operate": everything else. */
  kind: "send" | "destroy" | "operate";
  /** Set when the chain caps the size of each call. It does not cap how many calls are made. */
  limit?: string;
}

export interface Permissions {
  powers: Power[];
  /** Number of chain calls allowed, after the extra blocks applied by the proxy pallet. */
  callCount: number;
  /** Every call the chain lets anyone make is allowed, so the list below it adds nothing to know. */
  fullControl: boolean;
}

export interface Delegate {
  address: string;
  type: string;
  delayBlocks: number;
  /** True when this wallet pays the delegate's transaction fees. */
  walletPaysFees: Check<boolean>;
  permissions: Check<Permissions>;
}

/** Someone who can act for the wallet by acting for one of its delegates. */
export interface IndirectDelegate {
  address: string;
  type: string;
  through: string;
  throughType: string;
  delayBlocks: number;
  permissions: Permissions;
}

export interface Announcement {
  delegate: string;
  callHash: string;
  height: number;
  /** waiting / ready: can still run. expired: made before the chain's cut-off, can never run. */
  state: "waiting" | "ready" | "expired";
  /** First block at which it can run under any of the delegate's permissions. Null when it cannot. */
  readyAt: number | null;
  /** The same for each permission the delegate holds, soonest first. Which one applies depends on the hidden action. */
  readyFor: { type: string; readyAt: number }[];
}

export interface StandingOrder {
  id: string;
  expiresAt: string;
  state: "open" | "partly-filled" | "finished" | "expired";
}

export interface WalletSwap {
  executableAt: number | null;
  newKeyHash: string | null;
  disputedAt: number | null;
  /** The chain's admin cleared a dispute but kept the wallet locked. */
  recoveryLocked: boolean;
}

export interface ChildHotkey {
  hotkey: string;
  subnet: number;
  child: string;
  sharePercent: number;
}

export interface PendingChildren {
  hotkey: string;
  subnet: number;
  activeFrom: number;
  /** Empty means all children are about to be removed. */
  children: { child: string; sharePercent: number }[];
}

export interface StakePosition {
  subnet: number;
  hotkey: string;
  /** Whole units as an exact decimal string. TAO on subnet 0, that subnet's alpha elsewhere. Includes stake that is locked. */
  amount: string;
}

export interface Account {
  exists: boolean;
  /** Zero means this account has never signed a transaction. */
  transactionsSigned: number;
  freeTao: string;
  reservedTao: string;
  /** Set when the address is a hotkey, which is usually not what the user meant to check. */
  hotkeyOwnedBy: string | null;
}

export interface Finding {
  id: string;
  level: Level;
  title: string;
  detail: string;
  /** The address the finding is about, when there is one. */
  about?: string;
  /** The permission type the finding is about, when there is one. */
  role?: string;
}

export interface Report {
  format: "tao-permission-check/report";
  version: 1;
  address: string;
  network: { name: string; genesisHash: string; node: string; runtimeVersion: number };
  /** The age is measured against this computer's clock. Null when the block has no readable time. */
  block: { number: number; hash: string; time: string | null; ageSeconds: number | null };
  account: Check<Account>;
  delegates: Check<Delegate[]>;
  indirectDelegates: Check<IndirectDelegate[]>;
  announcements: Check<Announcement[]>;
  standingOrders: Check<StandingOrder[]>;
  walletSwap: Check<WalletSwap | null>;
  hotkeys: Check<string[]>;
  childHotkeys: Check<ChildHotkey[]>;
  pendingChildHotkeys: Check<PendingChildren[]>;
  autoStake: Check<{ subnet: number; hotkey: string }[]>;
  stake: Check<StakePosition[]>;
  /** The calls behind each permission shown above. See `callListName` for the keys. */
  callLists: Record<string, string[]>;
  findings: Finding[];
  /** One plain sentence for each part that could not be read. */
  couldNotCheck: string[];
  limits: readonly string[];
}
