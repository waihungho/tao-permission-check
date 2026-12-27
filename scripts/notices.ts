// Collects the licence text of every package whose code ends up in a built file.
// The build stops when a package has a licence that nobody has looked at yet, or no licence text.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Licences that allow bundling when their text is kept with the copy. */
const REVIEWED = new Set(["MIT"]);

/** Packages that name a licence but do not ship its text. Each copy came from the package's own repository. */
const TEXT_FROM_REPOSITORY: Record<string, string> = { "scale-ts@1.6.1": "scripts/licences/scale-ts@1.6.1.txt" };

/** Takes esbuild's lists of the files it bundled. */
export function packagesIn(metafiles: { inputs: Record<string, unknown> }[]): string[] {
  const folders = new Set<string>();
  for (const { inputs } of metafiles) {
    for (const file of Object.keys(inputs)) {
      const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file);
      if (m) folders.add(m[1]!);
    }
  }
  return [...folders].sort();
}

export function noticesFor(folders: string[]): string {
  const parts = folders.map((folder) => {
    const { name, version, license, repository } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    const id = `${name}@${version}`;
    if (!REVIEWED.has(license)) throw new Error(`${id} has the licence "${license}", which has not been reviewed. See scripts/notices.ts.`);
    const own = readdirSync(folder).find((f) => /^licen[cs]e(\.|$)/i.test(f));
    const path = own ? join(folder, own) : TEXT_FROM_REPOSITORY[id];
    if (!path || !existsSync(path)) throw new Error(`${id} ships no licence text. Add it from the package's repository. See scripts/notices.ts.`);
    const source = typeof repository === "string" ? repository : repository?.url;
    return `${id}\nLicence: ${license}${source ? `\nSource: ${source.replace(/^git\+/, "")}` : ""}\n\n${readFileSync(path, "utf8").trim()}\n`;
  });
  const line = "-".repeat(72);
  return ["TAO Permission Check contains code from the packages below. Their authors keep the copyright.\n", ...parts].join(`\n${line}\n\n`);
}
