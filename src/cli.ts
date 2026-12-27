import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { oneLine } from "./core/chain.ts";
import {
  Chain, compare, comparisonText, connectToAny, isNetworkName, leadOf, mask, NETWORKS, parseAddress, parseSaved, printable, readWallet, reportText, type Rpc, save, SavedFileError,
} from "./core/index.ts";

export const EXIT = {
  ok: 0,
  changed: 1,
  usage: 2,
  incomplete: 3,
  warnings: 4,
} as const;

const HELP = `TAO Permission Check: who can act for a Bittensor wallet, from public chain data.

Usage
  tao-permission-check <address>                     Show who can act and what they can do
  tao-permission-check save <address> --file <path>  Save today's permissions
  tao-permission-check check --file <path>           Fail if permissions differ from the saved file

Options
  --network <finney|test>  Network to read (default finney)
  --node <wss://...>       Use this node instead of the public ones
  --json                   Print JSON
  --mask                   Shorten addresses in the output, for logs other people can read
  --fail-on-warning        Exit 4 when a warning is found (first form only)
  --help, --version

Exit codes
  0  Done. For "check": permissions have not changed
  1  Permissions changed, in the wallet or by a chain upgrade
  2  Wrong use: bad address, option or saved file, or a file that cannot be written
  3  Something could not be checked. Never treat this as "nothing found"
  4  A warning was found and --fail-on-warning was given

It only reads. It never asks for a key, and it cannot prove that a wallet is secure.`;

export interface Io {
  out(text: string): void;
  err(text: string): void;
  connect(nodes: readonly string[]): Promise<Rpc>;
  /** The present, in milliseconds. */
  now(): number;
}

class UsageError extends Error {}

function options(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        network: { type: "string" }, node: { type: "string" }, file: { type: "string" },
        json: { type: "boolean" }, mask: { type: "boolean" }, "fail-on-warning": { type: "boolean" },
        help: { type: "boolean", short: "h" }, version: { type: "boolean" },
      },
    });
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
}

export async function run(argv: string[], io: Io): Promise<number> {
  let shorten = false;
  try {
    const { values: o, positionals } = options(argv);
    shorten = o.mask ?? false;
    const print = (data: unknown, text: () => string) => {
      const s = o.json ? JSON.stringify(data, null, 2) : text();
      io.out(show(s, shorten));
    };
    if (o.version) return io.out(VERSION), EXIT.ok;
    if (o.help) return io.out(HELP), EXIT.ok;
    if (!positionals.length) throw new UsageError("Give an address. Use --help to see how.");

    const command = positionals[0] === "save" || positionals[0] === "check" ? positionals.shift()! : "show";
    if (command !== "show" && !o.file) throw new UsageError(`"${command}" needs --file <path>.`);
    if (command === "show" && o.file) throw new UsageError('--file is used only with "save" and "check".');
    if (command !== "show" && o["fail-on-warning"]) throw new UsageError("--fail-on-warning is used only when showing a wallet.");
    if (positionals.length > (command === "check" ? 0 : 1)) throw new UsageError(command === "check" ? 'The address comes from the saved file. Do not give one to "check".' : "Give one address only.");

    const saved = command === "check" ? parseSaved(await readSaved(o.file!)) : null;
    const network = o.network ?? (saved && isNetworkName(saved.network.name) ? saved.network.name : "finney");
    if (!isNetworkName(network)) throw new UsageError(`Unknown network "${network}". Use finney or test.`);
    const typed = saved?.address ?? positionals[0];
    if (!typed) throw new UsageError("Give an address.");
    const address = parseAddress(typed);
    if (!address) throw new UsageError(`"${typed}" is not a Bittensor address. A Bittensor address starts with 5 and has 48 characters.`);

    const rpc = await io.connect(o.node ? [o.node] : NETWORKS[network].nodes);
    let report;
    try {
      report = await readWallet(await Chain.open(rpc), address, io.now);
    } finally {
      rpc.close();
    }

    if (saved) {
      const result = compare(saved, report);
      print(result, () => comparisonText(result));
      return { unchanged: EXIT.ok, changed: EXIT.changed, incomplete: EXIT.incomplete }[result.result];
    }
    if (command === "save") {
      if (report.couldNotCheck.length) io.err(show(report.couldNotCheck.join("\n"), shorten));
      let text;
      try {
        text = JSON.stringify(save(report), null, 2) + "\n";
      } catch (e) {
        if (!(e instanceof SavedFileError)) throw e;
        io.err(show(e.message, shorten));
        return EXIT.incomplete;
      }
      try {
        await writeFile(o.file!, text);
      } catch (e) {
        throw new UsageError(`Could not write ${o.file}: ${e instanceof Error ? e.message : String(e)}`);
      }
      const lead = leadOf(report);
      if (lead) io.err(show(`${lead.title}. ${lead.detail}`, shorten));
      io.out(`Saved the permissions at block ${report.block.number} to ${o.file}.`);
      return EXIT.ok;
    }
    print(report, () => reportText(report));
    if (report.couldNotCheck.length) return EXIT.incomplete;
    return o["fail-on-warning"] && report.findings.some((f) => f.level === "warning") ? EXIT.warnings : EXIT.ok;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (e instanceof UsageError || e instanceof SavedFileError) {
      io.err(show(message, shorten));
      return EXIT.usage;
    }
    io.err(show(`Could not check: ${oneLine(message)}`, shorten));
    return EXIT.incomplete;
  }
}

const show = (text: string, shorten: boolean) => printable(shorten ? mask(text) : text);

async function readSaved(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    throw new SavedFileError(`Could not read the saved permissions file ${path}. Create it with "save".`);
  }
}

declare const __VERSION__: string | undefined;
const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "development";

export const realIo: Io = {
  out: (t) => console.log(t),
  err: (t) => console.error(t),
  connect: (nodes) => connectToAny(nodes),
  now: Date.now,
};
