// Template placeholders. 1C templates (макеты) often carry markers that BSL replaces before the HTML
// reaches the field, e.g. restorePageScroll({{SCROLL_TOP}}) or style="width:{{PERCENT}}%".
// Before analysis each marker becomes "0" padded with spaces to the same length, so the JS and CSS
// parse and every reported line/column still points at the original file.

/** Default marker: {{NAME}} with Latin/Cyrillic letters, digits, _ and dots. */
export const DEFAULT_PLACEHOLDER = /\{\{\s*[A-Za-zА-Яа-яЁё_][\wА-Яа-яЁё.]*\s*\}\}/g;

export interface FilledTemplate {
  text: string;
  count: number;
  names: string[];
}

export function fillPlaceholders(text: string, pattern: RegExp | false = DEFAULT_PLACEHOLDER): FilledTemplate {
  if (!pattern) return { text, count: 0, names: [] };
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  const names = new Set<string>();
  let count = 0;
  const out = text.replace(re, (m) => {
    count++;
    names.add(m.replace(/^\{\{\s*|\s*\}\}$/g, ""));
    return "0".padEnd(m.length, " ");
  });
  return { text: out, count, names: [...names].sort() };
}
