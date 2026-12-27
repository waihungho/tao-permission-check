import { Chain, connectToAny, isNetworkName, LIMITS, NETWORKS, parseAddress, readWallet } from "../core/index.ts";
import { type El, errorView, reportView } from "./view.ts";

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = byId<HTMLFormElement>("form");
const input = byId<HTMLInputElement>("address");
const network = byId<HTMLSelectElement>("network");
const button = byId<HTMLButtonElement>("go");
const problem = byId("problem");
const status = byId("status");
const output = byId("output");

function make(e: El | string): Node {
  if (typeof e === "string") return document.createTextNode(e);
  const node = document.createElement(e.tag);
  for (const [k, v] of Object.entries(e.attrs ?? {})) node.setAttribute(k, v);
  node.append(...e.children.map(make));
  return node;
}

function show(view: El): void {
  output.replaceChildren(make(view));
  document.getElementById("result")?.focus();
}

byId("limits").append(...LIMITS.map((x) => make({ tag: "li", children: [x] })));

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const address = parseAddress(input.value);
  problem.textContent = address ? "" : "That is not a Bittensor address. It starts with 5 and has 48 characters. Check that you copied all of it.";
  input.setAttribute("aria-invalid", String(!address));
  if (!address) return input.focus();
  if (!isNetworkName(network.value)) return;

  // An old result must never sit next to a new address.
  output.replaceChildren();
  button.disabled = input.disabled = network.disabled = true;
  try {
    status.textContent = "Connecting to a public node…";
    const rpc = await connectToAny(NETWORKS[network.value].nodes);
    try {
      status.textContent = "Reading the chain's rules and this wallet…";
      show(reportView(await readWallet(await Chain.open(rpc), address)));
    } finally {
      rpc.close();
    }
  } catch (e) {
    show(errorView(e instanceof Error ? e.message : String(e)));
  } finally {
    status.textContent = "";
    button.disabled = input.disabled = network.disabled = false;
  }
});
