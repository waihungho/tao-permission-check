// Builds the command, the library and the static page into dist/.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { noticesFor, packagesIn } from "./notices.ts";

const { version } = JSON.parse(await readFile("package.json", "utf8"));
const shared = { bundle: true, format: "esm", target: "es2023", minify: false, metafile: true, legalComments: "eof", logLevel: "warning", define: { __VERSION__: JSON.stringify(version) } };

const see = "Contains open-source packages. Their licences are in THIRD-PARTY-NOTICES.txt next to this file.";

await mkdir("dist/web", { recursive: true });
const results = await Promise.all([
  build({ ...shared, entryPoints: ["src/main.ts"], outfile: "dist/cli.js", platform: "node", banner: { js: `#!/usr/bin/env node\n// ${see}` } }),
  build({ ...shared, entryPoints: ["src/core/index.ts"], outfile: "dist/index.js", platform: "neutral", mainFields: ["module", "main"], banner: { js: `// ${see}` } }),
  build({ ...shared, entryPoints: ["src/web/main.ts"], outfile: "dist/web/app.js", platform: "browser", minify: true, banner: { js: `// ${see}` } }),
]);
const notices = noticesFor(packagesIn(results.map((r) => r.metafile)));
await Promise.all([
  ...["dist", "dist/web"].map((dir) => writeFile(`${dir}/THIRD-PARTY-NOTICES.txt`, notices)),
  ...["index.html", "style.css"].map((f) => copyFile(`src/web/${f}`, `dist/web/${f}`)),
]);
