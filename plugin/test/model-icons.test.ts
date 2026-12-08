import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findSvgIconProblem } from "@getpaseo/plugin";
import { prettyModel } from "../client/format";
import { MODEL_VENDOR_IDS, resolveModelVendor, scopeSvgIds } from "../shared/model-vendor";

const here = dirname(fileURLToPath(import.meta.url));
const iconsDir = join(here, "..", "client", "icons", "models");

// 1. Validate every bundled official SVG against Paseo's icon sanitizer and cross-platform hygiene rules.
for (const vendor of MODEL_VENDOR_IDS) {
  const svg = readFileSync(join(iconsDir, `${vendor}.svg`), "utf8").trim();
  const problem = findSvgIconProblem(svg);
  assert.equal(problem, null, `${vendor}.svg failed Paseo validation: ${problem}`);
  assert.match(svg, /viewBox="0 0 24 24"/, `${vendor}.svg must use a 24x24 viewBox`);
  assert.doesNotMatch(svg, /\bwidth="1em"|\bheight="1em"|\bstyle="/i, `${vendor}.svg must not contain web-only sizing/style`);
  assert.doesNotMatch(svg, /<filter|<mask|<style|<script/i, `${vendor}.svg must stay cross-platform safe`);

  const scoped = scopeSvgIds(svg, ":r42:");
  assert.equal(findSvgIconProblem(scoped), null, `scoped ${vendor}.svg failed Paseo validation`);
  if (svg.includes("url(#")) {
    assert.notEqual(scoped, svg, `${vendor}.svg gradient ids should be scoped per instance`);
    assert.match(scoped, /-r42"/, `${vendor}.svg gradient ids should carry uid suffix`);
    assert.match(scoped, /-r42\)/, `${vendor}.svg url(#...) references should carry uid suffix`);
  } else {
    assert.equal(scoped, svg, `non-gradient ${vendor}.svg should remain untouched`);
  }
}

// 2. Verify model-first resolution and provider fallback behavior.
const cases: [string | null, string | null, string | null][] = [
  ["claude-opus-5-5", "claude", "claude"],
  ["anthropic/claude-3-7-sonnet", "openrouter", "claude"],
  ["claude-sonnet-4", "antigravity", "claude"],
  ["gpt-6.2-sol", "codex", "openai"],
  ["gpt-6-astra", "codex", "openai"],
  ["o3-mini", "openai", "openai"],
  ["openai/o4-mini", "opencode", "openai"],
  ["gemini-4-neon", "antigravity", "gemini"],
  ["gemini-2.5-pro", "better-paseo-antigravity", "gemini"],
  ["google/gemini-2.5-flash", "openrouter", "gemini"],
  ["gemma-3-27b", "ollama", "gemma"],
  ["deepseek/deepseek-r1", "openrouter", "deepseek"],
  ["deepseek-chat", "opencode", "deepseek"],
  ["qwen3-coder-480b", "opencode", "qwen"],
  ["qwq-32b", "ollama", "qwen"],
  ["x-ai/grok-4", "openrouter", "grok"],
  ["moonshotai/kimi-k2", "openrouter", "kimi"],
  ["z-ai/glm-5", "openrouter", "zai"],
  ["glm-4.5", "opencode", "zai"],
  ["minimax-m2", "opencode", "minimax"],
  ["doubao-seed-1.6", "opencode", "doubao"],
  ["meta-llama/llama-4-maverick", "openrouter", "meta"],
  ["mistralai/devstral-small", "openrouter", "mistral"],
  ["codestral-latest", "mistral", "mistral"],
  ["hunyuan-t1", "opencode", "hunyuan"],
  ["step-2-16k", "opencode", "stepfun"],
  ["ernie-4.5", "opencode", "wenxin"],
  ["command-a-03-2025", "cohere", "cohere"],
  ["sonar-pro", "perplexity", "perplexity"],
  ["nvidia/llama-3.1-nemotron-70b", "openrouter", "meta"],
  ["nvidia/nemotron-4-340b", "openrouter", "nvidia"],
  ["01-ai/yi-lightning", "openrouter", "yi"],
  ["baichuan4-turbo", "opencode", "baichuan"],
  ["spark-4.0-ultra", "opencode", "spark"],
  ["amazon/nova-pro-v1", "aws", "aws"],
  // Provider fallbacks when model is missing or unrecognized
  [null, "antigravity", "antigravity"],
  [null, "better-paseo-antigravity", "antigravity"],
  ["custom-local-model", "opencode", "opencode"],
  [null, "copilot", "copilot"],
  [null, "cursor", "cursor"],
  [null, "devin", "devin"],
  [null, "kiro", "kiro"],
  [null, "pi", "pi"],
  [null, "omp", "pi"],
  // Unknown provider returns null so UI delegates to Paseo's <ProviderIcon />
  [null, "hermes", null],
  ["custom-model", "my-custom-provider", null],
];

for (const [model, provider, expected] of cases) {
  assert.equal(
    resolveModelVendor(model, provider),
    expected,
    `resolveModelVendor(${JSON.stringify(model)}, ${JSON.stringify(provider)})`,
  );
}

// 3. Verify prettyModel formatting across vendors.
assert.equal(prettyModel("claude-opus-5-5", "claude"), "Opus 5.5");
assert.equal(prettyModel("anthropic/claude-sonnet-4-5", "openrouter"), "Sonnet 4.5");
assert.equal(prettyModel("gpt-6.2-sol", "codex"), "GPT-6.2-Sol");
assert.equal(prettyModel("gemini-4-neon", "antigravity"), "Gemini 4 Neon");
assert.equal(prettyModel("google/gemini-2.5-pro", "openrouter"), "Gemini 2.5 Pro");
assert.equal(prettyModel("deepseek/deepseek-r1", "openrouter"), "deepseek-r1");
assert.equal(prettyModel(null, "codex"), "codex");

console.log(`model-icons tests passed (${MODEL_VENDOR_IDS.length} official SVGs verified)`);
