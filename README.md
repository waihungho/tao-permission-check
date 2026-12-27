# TAO Permission Check

**A Bittensor upgrade can change what other people may do with your wallet, without you signing anything. This tool names the exact calls that changed and fails your build.**

**[Open the web page](https://waihungho.github.io/tao-permission-check/)** · [Source code](https://github.com/waihungho/tao-permission-check)

This happened on 18 December 2026. If you had given a staking service the `Staking` permission, runtime 509 also let that service spend your TAO on new stake and lock it:

```text
THE CHAIN CHANGED THE Staking PERMISSION (runtime 508 to 509)
  Nobody signed anything in your wallet. This permission was already given:
    5C7L…kqWt may act as Staking, delay 0 blocks
  It can now also make these calls:
    + SubtensorModule.add_stake_and_lock  Spend TAO on new stake and lock it, so it cannot be freely sold
```

(Shortened. The wallet is invented; the call lists are real.) Runtime 601 took the call away three days later.

```bash
git clone https://github.com/waihungho/tao-permission-check.git
cd tao-permission-check
npm ci && npm run build
npm run demo     # the story above, with no network
npm run prove    # the same change, read from the real chain at both blocks
```

It reads public chain data only: no key, no wallet connection, no account. There is a command, a library, a GitHub Action and a web page. Built for the 2026 Bittensor Global Hackathon.

## The real case

| | Block | Runtime | Calls `Staking` allows | Official source change |
| --- | ---: | ---: | ---: | --- |
| Before | 9,750,432 | 508 | 21 | |
| `add_stake_and_lock` added | 9,750,433 | 509 | 22 | [3491597](https://github.com/RaoFoundation/subtensor/commit/34915976f9ea052687c3560dbd269a2fd27f7d65) |
| `add_stake_and_lock` removed | 9,773,892 | 601 | 21 | [96f98a8](https://github.com/RaoFoundation/subtensor/commit/96f98a8f9ea374736819c64d3388ebbdc3282b19) |

`add_stake_and_lock` spends the wallet's TAO on new stake and locks what it bought. It does not lock stake the wallet already had. (`Staking` could already lock stake or TAO as a miner's collateral, which is a separate power, and still can.)

A [later source comment](https://github.com/RaoFoundation/subtensor/commit/050dbb0154f4336054d08db73379d6bf183e781e) says `Staking` "must not lock stake". We do not know of anyone who was harmed. The point is that a permission name stayed the same while its meaning changed.

It is not rare for the lists to move. We compared all 18 upgrades after runtime 488 (from block 9,442,681, early November 2026) up to runtime 602. The `Staking` list changed in 4 of them, and this check would have failed on 3. The fourth added one more way to trade stake, which is only reported.

## Why a type name is not enough

A Bittensor wallet can let other addresses act for it. The chain calls them proxies; this tool calls them delegates.

- **NonTransfer** cannot send your funds away, but it can burn your stake for good, and spend your TAO to create a subnet or register a hotkey.
- **Staking** cannot send funds away, but one large trade without a price limit can lose most of the value traded.
- A delegate can have delegates of its own, who can then act for your wallet too.
- Some announced actions on the chain are too old ever to run. Others can run now.

## Quick start

Needs Node.js 22.18 or later.

```bash
npm ci
npm run build
node dist/cli.js <address>
```

The examples below use the short name `tao-permission-check` for `node dist/cli.js`.

### Watch a wallet for changes

```bash
tao-permission-check save <address> --file wallet-permissions.json   # once, then review and commit the file
tao-permission-check check --file wallet-permissions.json            # any time after
```

`check` fails when:

- the wallet changed: delegates, their types or delays, delegates of delegates, who pays fees, new announced actions, new standing orders, a pending wallet swap, hotkeys, child hotkeys or auto-stake;
- the chain changed a permission the wallet has given: it gained or lost a power, or gained a call that this tool has no plain words for.

Some changes are shown but do not fail: one more call of a kind the delegate could already make, new calls under full control (`Any`), and an announcement or order that is no longer active. Balances and stake are ignored.

The saved file lists every allowed call, one on each line, so a review of the file shows the same change. It has a version number, now 2. Files of version 1 held no call list; the tool says so and asks you to save again.

If a change was intended, run `save` again and commit the new file.

### Web page

Open https://waihungho.github.io/tao-permission-check/, or run it yourself. `npm run build` also writes a static page to `dist/web/`. It gives the same answers as the command, from the same code. To try it, serve that folder with any web server:

```bash
python3 -m http.server --directory dist/web
```

It can be hosted anywhere that serves files over HTTPS. The browser talks to the public node directly, and the page's policy blocks every other connection. There is no tracking, and nothing is stored.

### GitHub Actions

Follow the steps at the top of [examples/github-actions.yml](examples/github-actions.yml). It uses `waihungho/tao-permission-check@v0.1.1`. The saved file holds full addresses, so in a public repository it shows which wallet you watch. Addresses in the log are shortened by default.

### Exit codes

| Code | Meaning |
| ---: | --- |
| 0 | Done. For `check`: permissions have not changed |
| 1 | Permissions changed, in the wallet or by a chain upgrade |
| 2 | Wrong use: bad address, option or saved file, or a file that cannot be written |
| 3 | Something could not be checked. Never treat this as "nothing found" |
| 4 | A warning was found and `--fail-on-warning` was given |

If a change is found and another part could not be read, the code is 1 and the output lists both.

### Options

| Option | Use |
| --- | --- |
| `--json` | Machine-readable output |
| `--mask` | Shorten addresses, for logs other people can read |
| `--network finney` or `test` | Main network (default) or test network |
| `--node wss://...` | Your own node instead of the public ones |
| `--fail-on-warning` | Exit 4 when a warning is found |

### Use it as a library

```js
import { checkWallet } from "./dist/index.js";

const report = await checkWallet("5...");
if (report.delegates.ok) console.log(report.delegates.value);
else console.log("Could not check:", report.delegates.reason);
```

Every part of a report is either `{ ok: true, value }` or `{ ok: false, reason }`, so a failed read cannot be mistaken for an empty one. The full shape is in [src/core/types.ts](src/core/types.ts).

## What it cannot know

- Whether someone else has your recovery phrase or a copy of a key.
- Who is behind an address, or whether you meant to approve them.
- Whether an address is a multisig, or who its members are.
- What an announced action will do. The chain publishes only its fingerprint.
- Limit orders that were signed but never sent to the chain.
- Delegates more than two steps away, or actions announced by a delegate of a delegate.
- Other keys bound to the wallet, such as post-quantum keys, and weight-setting rights that a hotkey gave to another key directly. These are on the chain, but this tool does not read them yet.
- What a permitted call means when this tool has no plain words for it. A new call like that fails the check, so that a person looks at it.

It also trusts the node it reads from. Use `--node` with your own node if that matters to you.

If the node's newest block is more than ten minutes old, the result is "could not check" (exit code 3), because a new delegate could be missing. Blocks come every 12 seconds and are normally final within about a minute, so ten minutes is far outside normal, yet leaves room for a computer clock that is a little wrong.

**It never says a wallet is safe, because no reader of public data can know that.** A result with no warnings means only that none of the risks it checks for was found at that block.

## Existing tools

If you only want to see who your delegates are, you may not need this tool. Checked on 28 December 2026:

- **Taostats** has a proxies tab on each account page, open without login, and a careful [permission table](https://taostats.io/docs/understanding-taostats/extrinsics/proxy-extrinsics). Its notes already warn that NonTransfer can burn stake. It is the better choice for browsing.
- **btcli** lists delegates with `btcli proxy list` and checks old wallet swaps with `btcli wallet swap-check`. Its [`proxy protect`](https://www.bittensor.com/docs/guides/protected-accounts) command prints the live call list before it creates a permission. It can also change delegates, which this tool cannot.
- **Talisman**'s browser extension can view and add proxy accounts, says its [release notes](https://docs.talisman.xyz/talisman/about/wallet-release-notes).

Those tools show a permission as it is now, or when you create it. This tool remembers what you accepted and tells you when it stops being true. It also puts delegates of delegates, and announcements that can still run, in the same result.

We read the pages linked above, not every page of each tool. We found no saved comparison there. Tell us if we missed one.

## How it works

1. Connects to a public node and picks the latest finalized block. Every read uses that one block.
2. Downloads the chain's description of its own data, so decoding follows chain upgrades.
3. Asks the chain which calls each permission type allows (`ProxyFilterRuntimeApi.get_proxy_filters`).
4. Removes calls that the chain's [proxy code](https://github.com/RaoFoundation/subtensor/blob/main/pallets/proxy/src/lib.rs) refuses to restricted delegates even though the list includes them. This rule, the way two permissions combine, and the rules for delays and announcements are written into the tool from the chain's source code, not read live.
5. Translates the remaining calls into plain words, and applies the warning rules in [src/core/findings.ts](src/core/findings.ts).

A permission type the chain does not describe is shown as unknown and gets a warning.

## Development

```bash
npm run check       # types, build and tests, with no network
npm run test:live   # reads the real public nodes
```

Tests use an in-memory chain with invented addresses, the saved description of runtime 602, and the real `Staking` call lists of runtimes 508 to 602. To refresh that description, run `node scripts/save-chain-data.ts`.

There are two run-time dependencies, `@polkadot-api/metadata-builders` and `@polkadot-api/substrate-bindings`, both MIT and pinned. The build writes `THIRD-PARTY-NOTICES.txt` next to the built files, with the licence of every package inside them, and stops if a package has no licence text or one that nobody has reviewed.

## Licence

[MIT](LICENSE). The licences of the packages inside the built files are in `THIRD-PARTY-NOTICES.txt`, next to those files.

## How it was made

The code, tests and documents were written by an AI coding agent, directed by the project owner. All code was written during the hackathon.
