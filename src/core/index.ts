import { Chain } from "./chain.ts";
import { NETWORKS, type NetworkName } from "./networks.ts";
import { readWallet } from "./read.ts";
import { connectToAny } from "./rpc.ts";
import type { Report } from "./types.ts";

export { Chain, parseAddress } from "./chain.ts";
export { compare, parseSaved, save, SavedFileError } from "./compare.ts";
export type { CallChange, Change, Comparison, RuleChange, SavedPermissions } from "./compare.ts";
export { leadOf } from "./findings.ts";
export { LIMITS } from "./limits.ts";
export { isNetworkName, NETWORKS } from "./networks.ts";
export { MAX_BLOCK_AGE_SECONDS, readWallet } from "./read.ts";
export { connect, connectToAny, NodeError } from "./rpc.ts";
export type { Rpc } from "./rpc.ts";
export { comparisonText, mask, printable, reportText } from "./text.ts";
export type * from "./types.ts";

/** Connects, reads one wallet at the latest finalized block, and disconnects. */
export async function checkWallet(address: string, options: { network?: NetworkName; node?: string } = {}): Promise<Report> {
  const rpc = await connectToAny(options.node ? [options.node] : NETWORKS[options.network ?? "finney"].nodes);
  try {
    return await readWallet(await Chain.open(rpc), address);
  } finally {
    rpc.close();
  }
}
