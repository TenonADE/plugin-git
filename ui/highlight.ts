// 代码高亮：shiki 的细粒度包加 JavaScript 正则引擎，语言用到时才加载。
import type { HighlighterCore, LanguageInput, ThemedToken } from "shiki/core";
import type { Hunk } from "./parse.ts";

const LANGUAGES: Record<string, () => LanguageInput> = {
  typescript: () => import("shiki/langs/typescript.mjs"), tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"), jsx: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"), jsonc: () => import("shiki/langs/jsonc.mjs"),
  bash: () => import("shiki/langs/bash.mjs"), yaml: () => import("shiki/langs/yaml.mjs"), toml: () => import("shiki/langs/toml.mjs"),
  css: () => import("shiki/langs/css.mjs"), scss: () => import("shiki/langs/scss.mjs"), html: () => import("shiki/langs/html.mjs"),
  vue: () => import("shiki/langs/vue.mjs"), markdown: () => import("shiki/langs/markdown.mjs"), python: () => import("shiki/langs/python.mjs"),
  rust: () => import("shiki/langs/rust.mjs"), go: () => import("shiki/langs/go.mjs"), java: () => import("shiki/langs/java.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"), swift: () => import("shiki/langs/swift.mjs"), dart: () => import("shiki/langs/dart.mjs"),
  c: () => import("shiki/langs/c.mjs"), cpp: () => import("shiki/langs/cpp.mjs"), csharp: () => import("shiki/langs/csharp.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"), php: () => import("shiki/langs/php.mjs"), sql: () => import("shiki/langs/sql.mjs"),
};
const EXTENSIONS: Record<string, string> = {
  ts: "typescript", mts: "typescript", cts: "typescript", js: "javascript", mjs: "javascript", cjs: "javascript", jsonc: "jsonc",
  sh: "bash", zsh: "bash", yml: "yaml", htm: "html", svg: "html", xml: "html", md: "markdown", mdx: "markdown", py: "python", rs: "rust",
  kt: "kotlin", h: "c", cc: "cpp", hpp: "cpp", mm: "cpp", cs: "csharp", rb: "ruby",
};

export function languageOf(path: string): string | undefined {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const language = EXTENSIONS[extension] ?? extension;
  return Object.hasOwn(LANGUAGES, language) ? language : undefined;
}

let core: Promise<HighlighterCore> | undefined;

async function load(language: string) {
  core ??= Promise.all([import("shiki/core"), import("shiki/engine/javascript")]).then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
    createHighlighterCore({
      themes: [import("shiki/themes/github-light.mjs"), import("shiki/themes/github-dark.mjs")], langs: [], engine: createJavaScriptRegexEngine(),
    }));
  const highlighter = await core;
  await highlighter.loadLanguage(LANGUAGES[language]!());
  return highlighter;
}

export type Tokens = ThemedToken[][];

/** 按段落高亮。新旧两边分开处理，删除的行不影响后面新代码的语法状态。结果和段落里的行一一对应。 */
export async function highlight(hunks: Hunk[], language: string): Promise<Tokens[]> {
  const highlighter = await load(language);
  const tokenize = (lines: string[]) => highlighter.codeToTokens(lines.join("\n"), {
    lang: language, themes: { light: "github-light", dark: "github-dark" }, defaultColor: false, tokenizeMaxLineLength: 1000,
  }).tokens;
  return hunks.map(({ lines }) => {
    const before = tokenize(lines.filter(line => line.kind !== "add").map(line => line.text));
    const after = tokenize(lines.filter(line => line.kind !== "delete").map(line => line.text));
    let [oldAt, newAt] = [0, 0];
    return lines.map(({ kind }) => {
      if (kind === "delete") return before[oldAt++]!;
      if (kind === "context") oldAt++;
      return after[newAt++]!;
    });
  });
}
