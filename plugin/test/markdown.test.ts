import assert from "node:assert/strict";
import { parseMarkdownBlocks, parseMarkdownInline, stripMarkdown, toggleMarkdownTaskLine } from "../shared/markdown";

// 1. Block-level parsing: headings, paragraphs, lists, tasks, quotes, code fences, hr, tables
const doc = [
  "# 实验结论",
  "",
  "普通段落含 **加粗**、*斜体*、`inline_code` 与 [文档](https://paseo.sh/docs)。",
  "",
  "## 待跟进",
  "- [ ] 跑通 benchmark",
  "  - [x] 修复归档区泄漏",
  "- 普通列表项",
  "1. 第一步",
  "2. 第二步",
  "",
  "> 引用第一行",
  "> 引用第二行",
  "",
  "```ts",
  "const x = 1;",
  "console.log(x);",
  "```",
  "",
  "---",
  "",
  "| 指标 | 结果 |",
  "| --- | --- |",
  "| 延迟 | **12ms** |",
  "| 吞吐 | 4.8k/s |",
].join("\n");

const blocks = parseMarkdownBlocks(doc);
assert.equal(blocks.length, 8);
assert.deepEqual(blocks[0], { type: "heading", level: 1, text: "实验结论" });
assert.equal(blocks[1].type, "paragraph");
assert.deepEqual(blocks[2], { type: "heading", level: 2, text: "待跟进" });

assert.equal(blocks[3].type, "list");
if (blocks[3].type === "list") {
  assert.equal(blocks[3].items.length, 5);
  assert.deepEqual(blocks[3].items[0], { kind: "task", indent: 0, checked: false, lineIndex: 5, text: "跑通 benchmark" });
  assert.deepEqual(blocks[3].items[1], { kind: "task", indent: 1, checked: true, lineIndex: 6, text: "修复归档区泄漏" });
  assert.deepEqual(blocks[3].items[2], { kind: "bullet", indent: 0, lineIndex: 7, text: "普通列表项" });
  assert.deepEqual(blocks[3].items[3], { kind: "ordered", indent: 0, marker: "1.", lineIndex: 8, text: "第一步" });
  assert.deepEqual(blocks[3].items[4], { kind: "ordered", indent: 0, marker: "2.", lineIndex: 9, text: "第二步" });
}

assert.deepEqual(blocks[4], { type: "blockquote", lines: ["引用第一行", "引用第二行"] });
assert.deepEqual(blocks[5], { type: "code", lang: "ts", code: "const x = 1;\nconsole.log(x);" });
assert.deepEqual(blocks[6], { type: "hr" });
assert.deepEqual(blocks[7], {
  type: "table",
  headers: ["指标", "结果"],
  rows: [
    ["延迟", "**12ms**"],
    ["吞吐", "4.8k/s"],
  ],
});

// 2. Inline parsing: emphasis, nested, code, links, bare URLs, snake_case preservation, unsafe URL rejection
const inline = parseMarkdownInline("hello **bold *bi*** ~~del~~ `foo_bar` snake_case [safe](https://example.com) [bad](javascript:alert(1)) https://paseo.sh.");
assert.deepEqual(inline, [
  { type: "text", text: "hello " },
  {
    type: "strong",
    children: [
      { type: "text", text: "bold " },
      { type: "em", children: [{ type: "text", text: "bi" }] },
    ],
  },
  { type: "text", text: " " },
  { type: "strike", children: [{ type: "text", text: "del" }] },
  { type: "text", text: " " },
  { type: "code", text: "foo_bar" },
  { type: "text", text: " snake_case " },
  { type: "link", label: "safe", url: "https://example.com" },
  { type: "text", text: " [bad](javascript:alert(1)) " },
  { type: "link", label: "https://paseo.sh", url: "https://paseo.sh" },
  { type: "text", text: "." },
]);

// 3. Interactive task toggling preserves indentation, bullet char, and surrounding lines
const toggled1 = toggleMarkdownTaskLine(doc, 5);
assert.ok(toggled1.includes("- [x] 跑通 benchmark"));
assert.ok(toggled1.includes("  - [x] 修复归档区泄漏"));
const toggled2 = toggleMarkdownTaskLine(toggled1, 6);
assert.ok(toggled2.includes("  - [ ] 修复归档区泄漏"));
// Non-task line is a no-op
assert.equal(toggleMarkdownTaskLine(doc, 0), doc);

// 4. stripMarkdown removes formatting syntax cleanly
const stripped = stripMarkdown("## 方案 **A**\n- [ ] 检查 `api.ts`\n> 看 [链接](https://example.com)");
assert.equal(stripped, "方案 A\n☐ 检查 api.ts\n看 链接");

console.log("markdown tests passed");
