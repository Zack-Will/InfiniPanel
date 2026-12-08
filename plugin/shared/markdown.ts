/**
 * Pure, cross-platform GFM-subset Markdown parser for InfiniPanel sticky notes.
 * Kept in `shared/` with zero React or Node imports so client UI and unit tests share one implementation.
 */

export type MdInline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; label: string; url: string }
  | { type: "strong"; children: MdInline[] }
  | { type: "em"; children: MdInline[] }
  | { type: "strike"; children: MdInline[] };

export interface MdListItem {
  kind: "bullet" | "ordered" | "task";
  indent: number;
  marker?: string;
  checked?: boolean;
  lineIndex: number;
  text: string;
}

export type MdBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { type: "code"; lang: string; code: string }
  | { type: "hr" }
  | { type: "blockquote"; lines: string[] }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "list"; items: MdListItem[] }
  | { type: "paragraph"; lines: string[] };

const HEADING_RE = /^(#{1,4})\s+(.+?)\s*#*$/;
const FENCE_RE = /^(\s*)(`{3,}|~{3,})\s*([a-zA-Z0-9_+-]*)\s*$/;
const HR_RE = /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})\s*$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const TASK_RE = /^(\s*)([-*+])\s+\[([ xX])\]\s+(.*)$/;
const BULLET_RE = /^(\s*)([-*+])\s+(.*)$/;
const ORDERED_RE = /^(\s*)(\d+[.)])\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function isSafeUrl(url: string): boolean {
  const trimmed = url.trim();
  return /^https?:\/\/[^\s]+$/i.test(trimmed) || /^mailto:[^\s]+$/i.test(trimmed);
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((cell) => cell.trim());
}

function isTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  if (!lines[idx].includes("|")) return false;
  return TABLE_SEP_RE.test(lines[idx + 1]);
}

function parseListLine(line: string, lineIndex: number): MdListItem | null {
  const task = TASK_RE.exec(line);
  if (task) {
    return {
      kind: "task",
      indent: Math.min(3, Math.floor(task[1].length / 2)),
      checked: task[3].toLowerCase() === "x",
      lineIndex,
      text: task[4],
    };
  }
  const bullet = BULLET_RE.exec(line);
  if (bullet) {
    return {
      kind: "bullet",
      indent: Math.min(3, Math.floor(bullet[1].length / 2)),
      lineIndex,
      text: bullet[3],
    };
  }
  const ordered = ORDERED_RE.exec(line);
  if (ordered) {
    return {
      kind: "ordered",
      indent: Math.min(3, Math.floor(ordered[1].length / 2)),
      marker: ordered[2],
      lineIndex,
      text: ordered[3],
    };
  }
  return null;
}

function isBlockBoundary(lines: string[], idx: number): boolean {
  const line = lines[idx];
  if (!line.trim()) return true;
  if (HEADING_RE.test(line)) return true;
  if (FENCE_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (QUOTE_RE.test(line)) return true;
  if (parseListLine(line, idx) !== null) return true;
  if (isTableStart(lines, idx)) return true;
  return false;
}

export function parseMarkdownBlocks(src: string): MdBlock[] {
  const normalized = src.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const markerChar = fence[2][0];
      const markerLen = fence[2].length;
      const lang = fence[3] ?? "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const closeMatch = FENCE_RE.exec(lines[i]);
        if (closeMatch && closeMatch[2][0] === markerChar && closeMatch[2].length >= markerLen && !closeMatch[3]) {
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      blocks.push({ type: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    // Heading
    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length as 1 | 2 | 3 | 4, text: heading[2].trim() });
      i++;
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // Pipe table
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        const row = splitTableRow(lines[i]);
        while (row.length < headers.length) row.push("");
        rows.push(row.slice(0, headers.length));
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Blockquote
    if (QUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const qm = QUOTE_RE.exec(lines[i]);
        if (!qm) break;
        quoteLines.push(qm[1]);
        i++;
      }
      blocks.push({ type: "blockquote", lines: quoteLines });
      continue;
    }

    // List (bullet, ordered, task)
    const firstList = parseListLine(line, i);
    if (firstList) {
      const items: MdListItem[] = [firstList];
      i++;
      while (i < lines.length) {
        const nextItem = parseListLine(lines[i], i);
        if (!nextItem) break;
        items.push(nextItem);
        i++;
      }
      blocks.push({ type: "list", items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockBoundary(lines, i)) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push({ type: "paragraph", lines: paraLines });
  }

  return blocks;
}

function pushText(out: MdInline[], text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === "text") {
    last.text += text;
  } else {
    out.push({ type: "text", text });
  }
}

function findClosingDelimiter(src: string, from: number, delim: string): number {
  let idx = from;
  while (idx < src.length) {
    if (src[idx] === "\\" && idx + 1 < src.length) {
      idx += 2;
      continue;
    }
    if (src[idx] === "`") {
      const endTick = src.indexOf("`", idx + 1);
      if (endTick !== -1) {
        idx = endTick + 1;
        continue;
      }
    }
    if (src.startsWith(delim, idx)) {
      // For `**bold *italic***`, keep the leading `*` inside for inner italic and match the trailing `**`.
      if (delim.length === 2 && delim[0] === delim[1] && src[idx + 2] === delim[0]) {
        idx++;
        continue;
      }
      if (idx > from && src[idx - 1] !== " ") return idx;
    }
    idx++;
  }
  return -1;
}

export function parseMarkdownInline(src: string, depth = 0): MdInline[] {
  if (!src) return [];
  if (depth > 4) return [{ type: "text", text: src }];
  const out: MdInline[] = [];
  let i = 0;

  while (i < src.length) {
    const ch = src[i];

    // Escaped punctuation: \* \` \[ etc.
    if (ch === "\\" && i + 1 < src.length && /[\\`*_{}[\]()#+\-.!~|>]/.test(src[i + 1])) {
      pushText(out, src[i + 1]);
      i += 2;
      continue;
    }

    // Inline code: `code`
    if (ch === "`") {
      const end = src.indexOf("`", i + 1);
      if (end > i + 1) {
        out.push({ type: "code", text: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Markdown link: [label](url)
    if (ch === "[") {
      const closeBracket = src.indexOf("]", i + 1);
      if (closeBracket > i + 1 && src[closeBracket + 1] === "(") {
        const closeParen = src.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = src.slice(i + 1, closeBracket);
          const url = src.slice(closeBracket + 2, closeParen).trim();
          if (isSafeUrl(url)) {
            out.push({ type: "link", label, url });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // Bare HTTP(S) URL
    if ((ch === "h" || ch === "H") && /^https?:\/\//i.test(src.slice(i))) {
      const m = /^https?:\/\/[^\s<>()]+/i.exec(src.slice(i));
      if (m) {
        let url = m[0];
        // Trim trailing sentence punctuation
        while (/[.,;:!?]$/.test(url)) url = url.slice(0, -1);
        if (isSafeUrl(url)) {
          out.push({ type: "link", label: url, url });
          i += url.length;
          continue;
        }
      }
    }

    // Strikethrough: ~~text~~
    if (src.startsWith("~~", i) && src[i + 2] !== " ") {
      const end = findClosingDelimiter(src, i + 2, "~~");
      if (end > i + 2) {
        out.push({ type: "strike", children: parseMarkdownInline(src.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    }

    // Bold + Italic: ***text***
    if (src.startsWith("***", i) && src[i + 3] !== " ") {
      const end = findClosingDelimiter(src, i + 3, "***");
      if (end > i + 3) {
        out.push({
          type: "strong",
          children: [{ type: "em", children: parseMarkdownInline(src.slice(i + 3, end), depth + 1) }],
        });
        i = end + 3;
        continue;
      }
    }

    // Bold: **text** or __text__
    if ((src.startsWith("**", i) || src.startsWith("__", i)) && src[i + 2] !== " ") {
      const delim = src.slice(i, i + 2);
      const end = findClosingDelimiter(src, i + 2, delim);
      if (end > i + 2) {
        out.push({ type: "strong", children: parseMarkdownInline(src.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    }

    // Italic: *text* or _text_ (avoid matching snake_case mid-word underscores)
    if (
      (ch === "*" || (ch === "_" && (i === 0 || !/[a-zA-Z0-9]/.test(src[i - 1])))) &&
      src[i + 1] &&
      src[i + 1] !== " " &&
      src[i + 1] !== ch
    ) {
      const end = findClosingDelimiter(src, i + 1, ch);
      if (end > i + 1 && (ch === "*" || end + 1 >= src.length || !/[a-zA-Z0-9]/.test(src[end + 1]))) {
        out.push({ type: "em", children: parseMarkdownInline(src.slice(i + 1, end), depth + 1) });
        i = end + 1;
        continue;
      }
    }

    pushText(out, ch);
    i++;
  }

  return out;
}

/** Toggles `- [ ]` ↔ `- [x]` on a specific 0-based line index of a Markdown note. */
export function toggleMarkdownTaskLine(src: string, lineIndex: number): string {
  const eol = src.includes("\r\n") ? "\r\n" : "\n";
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  if (lineIndex < 0 || lineIndex >= lines.length) return src;
  const line = lines[lineIndex];
  const m = TASK_RE.exec(line);
  if (!m) return src;
  const nextMark = m[3].toLowerCase() === "x" ? " " : "x";
  lines[lineIndex] = `${m[1]}${m[2]} [${nextMark}] ${m[4]}`;
  return lines.join(eol);
}

function inlineToPlain(nodes: MdInline[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case "text":
        case "code":
          return n.text;
        case "link":
          return n.label;
        case "strong":
        case "em":
        case "strike":
          return inlineToPlain(n.children);
      }
    })
    .join("");
}

/** Strips Markdown syntax into clean readable plain text (for far-zoom cards & single-line labels). */
export function stripMarkdown(src: string): string {
  const blocks = parseMarkdownBlocks(src);
  if (!blocks.length) return src.trim();
  const parts: string[] = [];
  for (const b of blocks) {
    switch (b.type) {
      case "heading":
        parts.push(inlineToPlain(parseMarkdownInline(b.text)));
        break;
      case "paragraph":
        parts.push(b.lines.map((l) => inlineToPlain(parseMarkdownInline(l))).join(" "));
        break;
      case "blockquote":
        parts.push(b.lines.map((l) => inlineToPlain(parseMarkdownInline(l))).join(" "));
        break;
      case "list":
        for (const item of b.items) {
          const prefix = item.kind === "task" ? (item.checked ? "☑ " : "☐ ") : "• ";
          parts.push(prefix + inlineToPlain(parseMarkdownInline(item.text)));
        }
        break;
      case "code":
        parts.push(b.code.split("\n")[0] ?? "");
        break;
      case "table":
        parts.push(b.headers.map((h) => inlineToPlain(parseMarkdownInline(h))).join(" · "));
        break;
      case "hr":
        break;
    }
  }
  return parts.filter(Boolean).join("\n");
}
