export interface Network {
  name: string;
  nodes: readonly string[];
  genesisHash: string;
}

/** Public nodes that need no key. Later entries are used only when earlier ones do not connect. */
export const NETWORKS = {
  finney: {
    name: "finney",
    nodes: ["wss://entrypoint-finney.opentensor.ai:443", "wss://bittensor-finney.api.onfinality.io/public-ws"],
    genesisHash: "0x2f0555cc76fc2840a25a6ea3b9637146806f1f44b090c175ffde2a7e5ab36c03",
  },
  test: {
    name: "test",
    nodes: ["wss://test.finney.opentensor.ai:443"],
    genesisHash: "0x8f9cf856bf558a14440e75569c9e58594757048d7b3a84b5d25f6bd978263105",
  },
} as const satisfies Record<string, Network>;

export type NetworkName = keyof typeof NETWORKS;

export const isNetworkName = (x: string): x is NetworkName => Object.hasOwn(NETWORKS, x);

export const networkNameFor = (genesisHash: string): string =>
  Object.values(NETWORKS).find((n) => n.genesisHash === genesisHash)?.name ?? "unknown";
