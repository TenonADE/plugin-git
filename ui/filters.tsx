import { Check, ChevronDown, Search, X } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { HistoryFilters } from "../src/messages.ts";
import { Button, Popover, useT } from "./parts.tsx";

type Filter = "author" | "branch" | "date" | "path";
export const branchName = (ref: string) => ref.replace(/^refs\/(heads|remotes|tags)\//, "").replace(/^HEAD -> |^tag: /, "");

function dateValue(time?: number) {
  if (time === undefined) return "";
  const date = new Date(time * 1000);
  return new Date(date.valueOf() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function FilterMenu({ field, filters, choices, apply }: {
  field: Filter; filters: HistoryFilters; choices: string[]; apply(value: HistoryFilters): void;
}) {
  const t = useT();
  const [text, setText] = useState(field === "path" || field === "author" ? filters[field] ?? "" : "");
  const [start, setStart] = useState(dateValue(filters.since));
  const [end, setEnd] = useState(dateValue(filters.until));
  const value = text.trim();
  const path = value.replace(/\/+$/, "");
  const invalid = field === "path" && !!value && (path.startsWith("~") || /[:\\]/.test(path)
    || path.split("/").some(part => !part || part === "." || part === ".."));
  const update = (pick?: string) => {
    if (field === "date") apply({
      ...filters,
      since: start ? Math.max(0, new Date(start + "T00:00:00").valueOf() / 1000) : undefined,
      until: end ? new Date(end + "T23:59:59").valueOf() / 1000 : undefined,
    });
    else apply({ ...filters, [field]: pick || undefined });
  };
  if (field === "date") return (
    <div class="date-range">
      <label>{t.dateFrom}<input type="date" min="1970-01-01" max={end || undefined} value={start} onInput={e => setStart(e.currentTarget.value)} /></label>
      <label>{t.dateTo}<input type="date" min={start || "1970-01-01"} value={end} onInput={e => setEnd(e.currentTarget.value)} /></label>
      <div class="filter-actions">
        <Button variant="ghost" onClick={() => apply({ ...filters, since: undefined, until: undefined })}>{t.all}</Button>
        <Button variant="primary" disabled={!!end && start > end} onClick={() => update()}>{t.apply}</Button>
      </div>
    </div>
  );
  const label = field === "branch" ? t.graphBranch : field === "author" ? t.authorHint : t.pathHint;
  const selected = filters[field];
  const items = choices.filter(item => branchName(item).toLowerCase().includes(value.toLowerCase()));
  return (
    <>
      <div class="filter-actions">
        <input type="search" placeholder={label} aria-label={label} value={text} spellcheck={false}
          onInput={e => setText(e.currentTarget.value)} onKeyDown={e => {
            if (e.key === "Enter" && !e.isComposing && !invalid) {
              if (field === "branch" && !items.length) return;
              update(field === "branch" ? items[0] : field === "path" ? path : value);
            }
          }} />
        {field !== "branch" && <Button disabled={invalid} onClick={() => update(field === "path" ? path : value)}>{t.apply}</Button>}
      </div>
      {invalid && <p class="muted">{t.errors.outside}</p>}
      <button class="item" type="button" onClick={() => update()}>{t.all}{!selected && <Check />}</button>
      {items.map(item => <button key={item} class="item" type="button" onClick={() => update(item)}>
        <span class="name">{field === "branch" ? branchName(item) : item}</span>{selected === item && <Check />}
      </button>)}
    </>
  );
}

export function Filters({ value, onChange, branches, authors, count }: {
  value: HistoryFilters; onChange(next: HistoryFilters): void; branches: string[]; authors: string[]; count: string;
}) {
  const t = useT();
  const [menu, setMenu] = useState<Filter>();
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(value.query ?? "");
  const dates = [dateValue(value.since), dateValue(value.until)];
  const active = { branch: value.branch && branchName(value.branch), author: value.author, path: value.path,
    date: dates.some(Boolean) ? dates.join(" – ") : "" };
  const labels = { branch: t.graphBranch, author: t.graphAuthor, date: t.graphDate, path: t.graphPath };
  const apply = (next: HistoryFilters) => {
    setMenu(undefined);
    onChange(next);
  };
  useEffect(() => {
    if ((value.query ?? "") === query.trim()) return;
    const timer = setTimeout(() => onChange({ ...value, query: query.trim() || undefined }), 240);
    return () => clearTimeout(timer);
  }, [query, value]);
  useEffect(() => {
    const focus = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "f" && search.current?.getClientRects().length) {
        e.preventDefault();
        search.current.select();
      }
    };
    window.addEventListener("keydown", focus);
    return () => window.removeEventListener("keydown", focus);
  }, []);
  return (
    <div class="log-tools">
      <label class="log-search">
        <Search /><input type="search" ref={search} spellcheck={false} placeholder={t.searchCommits} aria-label={t.searchCommits}
          value={query} onInput={e => setQuery(e.currentTarget.value)} />
      </label>
      <div class="log-picks">
        {(["branch", "author", "date", "path"] as const).map(field => (
          <button key={field} class={"log-pick" + (active[field] ? " selected" : "")} type="button"
            aria-expanded={menu === field} title={active[field] || labels[field]} onClick={() => setMenu(menu === field ? undefined : field)}>
            <span>{labels[field]}</span><b class="name">{active[field] || t.all}</b><ChevronDown />
          </button>
        ))}
        {menu && <Popover key={menu} label={labels[menu]} onClose={() => setMenu(undefined)}>
          <FilterMenu field={menu} filters={value} apply={apply} choices={menu === "branch" ? branches : menu === "author" ? authors : []} />
        </Popover>}
      </div>
      <span class="log-total">{count}</span>
      {(query || Object.values(active).some(Boolean)) &&
        <Button icon variant="ghost" aria-label={t.resetFilters} title={t.resetFilters} onClick={() => { setQuery(""); apply({}); }}><X /></Button>}
    </div>
  );
}
