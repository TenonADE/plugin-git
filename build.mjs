import { copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { build } from "esbuild";

await rm("package", { recursive: true, force: true });
await build({
  entryPoints: ["src/main.ts"], outfile: "package/dist/main.mjs",
  platform: "node", target: "node24", format: "esm", bundle: true, logLevel: "info",
});
// 网页不能联网，依赖全部打进来。语法高亮按语言拆开，用到才读取。
await build({
  entryPoints: ["ui/main.tsx"], define: { MOBILE: "false" }, outdir: "package/ui", chunkNames: "chunks/[name]-[hash]",
  platform: "browser", target: "chrome140", format: "esm", bundle: true, splitting: true, minify: true,
  jsx: "automatic", jsxImportSource: "preact", legalComments: "none", logLevel: "warning",
});
await cp("ui/index.html", "package/ui/index.html");
await copyFile("tenon-plugin.json", "package/tenon-plugin.json");
await copyFile("LICENSE", "package/LICENSE");

// 打包进来的第三方代码要附上许可证。
const bundled = { preact: "preact", "lucide-preact": "lucide-preact", shiki: "shiki", ajv: "@tenonade/protocol/node_modules/ajv" };
const notices = await Promise.all(Object.entries(bundled).map(async ([name, path]) => `${name}\n\n${await readFile(`node_modules/${path}/LICENSE`, "utf8")}`));
await writeFile("package/THIRD_PARTY_LICENSES.txt", notices.join("\n\n---\n\n"));
