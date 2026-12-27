/** Shown with every result: what public chain data cannot show, and what this tool does not look for. */
export const LIMITS: readonly string[] = [
  "This tool cannot tell whether someone else has your recovery phrase or a copy of a key.",
  "It cannot tell who is behind an address, or whether you meant to approve them.",
  "It cannot tell from an address alone whether the wallet is a multisig, or who its members are.",
  "It cannot show what an announced action will do. The chain publishes only its fingerprint.",
  "It cannot see limit orders that were signed but never sent to the chain.",
  "It follows delegates of delegates one step, not further, and does not list actions that such an indirect delegate has announced.",
  "It does not look for other keys bound to the wallet, such as post-quantum keys, or for weight-setting rights that a hotkey gave to another key directly.",
  "Permissions can change in the next block. A short list here does not mean the wallet is secure.",
];
