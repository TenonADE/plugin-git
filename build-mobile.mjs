import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";

const asset = "../../mobile/assets/git.html";
const { outputFiles } = await build({
  entryPoints: ["ui/mobile.ts"], outfile: "git.js", write: false, bundle: true, minify: true,
  target: ["safari15", "chrome100"], format: "esm", charset: "utf8", legalComments: "none",
  jsx: "automatic", jsxImportSource: "preact", define: { MOBILE: "true" },
  plugins: [{
    name: "mobile-highlight",
    setup(build) {
      build.onResolve({ filter: /^\.\/highlight\.ts$/ }, () => ({ path: resolve("ui/mobile-highlight.ts") }));
    },
  }],
});
const script = outputFiles.find(file => file.path.endsWith(".js")).text.replace(/<\/script/gi, "<\\/script");
const style = outputFiles.find(file => file.path.endsWith(".css")).text;
const hash = createHash("sha256").update(script).digest("base64");
const notices = await Promise.all(["preact", "lucide-preact", "highlight.js"].map(async name =>
  name + "\n" + await readFile("node_modules/" + name + "/LICENSE", "utf8")));
const html = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="format-detection" content="telephone=no">
<style>${style}</style></head><body><div id="app"></div><script type="module">${script}</script><!--${notices.join("\n")}--></body></html>
`;
if (process.argv.includes("--check")) {
  if (html !== await readFile(asset, "utf8")) throw new Error("Run node build-mobile.mjs to refresh the mobile Git page");
} else await writeFile(asset, html);
