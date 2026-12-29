// 只向 Preact 交付文本和固定的主题颜色，不生成或插入 HTML。
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import dart from "highlight.js/lib/languages/dart";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import json from "highlight.js/lib/languages/json";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import type { Hunk } from "./parse.ts";

for (const [name, grammar] of Object.entries({ bash, css, dart, go, java, json, python, rust, swift, typescript, xml, yaml })) {
  hljs.registerLanguage(name, grammar);
}
hljs.registerAliases(["js", "javascript", "jsx", "mjs", "cjs", "mts", "cts"], { languageName: "typescript" });

export function languageOf(path: string) {
  const name = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return hljs.getLanguage(name) ? name : undefined;
}

type Tokens = { content: string; htmlStyle?: { color: string } }[][];
const colors: Record<string, string> = {
  comment: "text-secondary", keyword: "status-error", tag: "status-error", meta: "status-error",
  string: "status-success", regexp: "status-success", attr: "accent-link", number: "accent-link",
  literal: "accent-link", title: "accent-link", type: "accent-link", built_in: "accent-link",
};

class Emitter {
  lines: Tokens = [[]];
  scopes: string[] = [];
  startScope(name: string) { this.scopes.push(name.split(".")[0]!); }
  endScope() { this.scopes.pop(); }
  openNode(name: string) { this.startScope(name); }
  closeNode() { this.endScope(); }
  addText(text: string) {
    const color = colors[this.scopes.at(-1)!];
    for (const [at, content] of text.split("\n").entries()) {
      if (at) this.lines.push([]);
      if (content) this.lines.at(-1)!.push({ content, htmlStyle: color ? { color: `var(--tn-${color})` } : undefined });
    }
  }
  __addSublanguage(other: Emitter) {
    this.addText(other.lines.map(line => line.map(t => t.content).join("")).join("\n"));
  }
  finalize() {}
  toHTML() { return ""; }
}
hljs.configure({ __emitter: Emitter });

export async function highlight(hunks: Hunk[], language: string): Promise<Tokens[]> {
  return hunks.map(({ lines }) => {
    if (lines.some(line => line.text.length > 2000)) return [];
    const tokenize = (skip: string) => {
      const text = lines.filter(line => line.kind !== skip).map(line => line.text).join("\n");
      const result = hljs.highlight(text, { language, ignoreIllegals: true });
      if (result.errorRaised) return [];
      return (result._emitter as Emitter).lines;
    };
    const before = tokenize("add");
    const after = tokenize("delete");
    if (!before.length || !after.length) return [];
    let oldAt = 0, newAt = 0;
    return lines.map(({ kind }) => {
      if (kind === "delete") return before[oldAt++]!;
      if (kind === "context") oldAt++;
      return after[newAt++]!;
    });
  });
}
