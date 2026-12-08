/**
 * Pure model-to-vendor icon resolution and SVG gradient-id scoping helpers.
 * Kept in `shared/` with zero React or Node imports so both client UI and unit tests can import it directly.
 */

export const MODEL_VENDOR_IDS = [
  "claude",
  "openai",
  "gemini",
  "gemma",
  "deepseek",
  "qwen",
  "grok",
  "kimi",
  "zai",
  "minimax",
  "doubao",
  "meta",
  "mistral",
  "hunyuan",
  "stepfun",
  "wenxin",
  "cohere",
  "perplexity",
  "nvidia",
  "yi",
  "baichuan",
  "spark",
  "aws",
  "antigravity",
  "copilot",
  "cursor",
  "opencode",
  "devin",
  "kiro",
  "pi",
  "ollama",
  "openrouter",
] as const;

export type ModelVendorId = (typeof MODEL_VENDOR_IDS)[number];

const MODEL_LEAF_RULES: readonly { vendor: ModelVendorId; pattern: RegExp }[] = [
  { vendor: "claude", pattern: /(^|[-_.:/])(claude|opus|sonnet|haiku)([-_.:/\d]|$)/ },
  { vendor: "openai", pattern: /(^|[-_.:/])(gpt|chatgpt|codex)([-_.:/\d]|$)/ },
  { vendor: "openai", pattern: /(^|[:/])o[134]($|[-_.:])/ },
  { vendor: "gemini", pattern: /(^|[-_.:/])gemini([-_.:/\d]|$)/ },
  { vendor: "gemma", pattern: /(^|[-_.:/])gemma([-_.:/\d]|$)/ },
  { vendor: "deepseek", pattern: /(^|[-_.:/])deepseek([-_.:/\d]|$)/ },
  { vendor: "qwen", pattern: /(^|[-_.:/])(qwen|qwq|qvq)([-_.:/\d]|$)/ },
  { vendor: "grok", pattern: /(^|[-_.:/])grok([-_.:/\d]|$)/ },
  { vendor: "kimi", pattern: /(^|[-_.:/])(kimi|moonshot)([-_.:/\d]|$)/ },
  { vendor: "zai", pattern: /(^|[-_.:/])(glm|chatglm|codegeex|zhipu)([-_.:/\d]|$)/ },
  { vendor: "minimax", pattern: /(^|[-_.:/])(minimax|abab)([-_.:/\d]|$)/ },
  { vendor: "doubao", pattern: /(^|[-_.:/])(doubao|seed-)([-_.:/\da-z]|$)/ },
  { vendor: "meta", pattern: /(^|[-_.:/])(llama|codellama)([-_.:/\d]|$)/ },
  { vendor: "mistral", pattern: /(^|[-_.:/])(mistral|mixtral|codestral|devstral|pixtral|ministral|magistral|mathstral)([-_.:/\d]|$)/ },
  { vendor: "hunyuan", pattern: /(^|[-_.:/])hunyuan([-_.:/\d]|$)/ },
  { vendor: "stepfun", pattern: /(^|[-_.:/])(stepfun|step-\d|step[123])([-_.:/\d]|$)/ },
  { vendor: "wenxin", pattern: /(^|[-_.:/])(ernie|wenxin)([-_.:/\d]|$)/ },
  { vendor: "cohere", pattern: /(^|[-_.:/])(command-|aya-|cohere)([-_.:/\da-z]|$)/ },
  { vendor: "perplexity", pattern: /(^|[-_.:/])(sonar|pplx|perplexity)([-_.:/\d]|$)/ },
  { vendor: "nvidia", pattern: /(^|[-_.:/])nemotron([-_.:/\d]|$)/ },
  { vendor: "yi", pattern: /(^|[:/])yi([-_.\d]|$)/ },
  { vendor: "baichuan", pattern: /(^|[-_.:/])baichuan([-_.:/\d]|$)/ },
  { vendor: "spark", pattern: /(^|[-_.:/])(spark|xfyun)([-_.:/\d]|$)/ },
  { vendor: "aws", pattern: /(^|[-_.:/])(nova-|titan-|bedrock)([-_.:/\da-z]|$)/ },
];

const NAMESPACE_RULES: readonly { vendor: ModelVendorId; pattern: RegExp }[] = [
  { vendor: "claude", pattern: /(^|\/)anthropic(\/|$)/ },
  { vendor: "openai", pattern: /(^|\/)openai(\/|$)/ },
  { vendor: "gemini", pattern: /(^|\/)google(\/|$)/ },
  { vendor: "deepseek", pattern: /(^|\/)deepseek(\/|$)/ },
  { vendor: "qwen", pattern: /(^|\/)(qwen|alibaba|aliyun)(\/|$)/ },
  { vendor: "grok", pattern: /(^|\/)(x-ai|xai)(\/|$)/ },
  { vendor: "kimi", pattern: /(^|\/)(moonshot|moonshotai|kimi)(\/|$)/ },
  { vendor: "zai", pattern: /(^|\/)(z-ai|zai|zhipu|zhipuai)(\/|$)/ },
  { vendor: "minimax", pattern: /(^|\/)minimax(\/|$)/ },
  { vendor: "doubao", pattern: /(^|\/)(bytedance|doubao|volcengine)(\/|$)/ },
  { vendor: "meta", pattern: /(^|\/)(meta-llama|meta)(\/|$)/ },
  { vendor: "mistral", pattern: /(^|\/)(mistralai|mistral)(\/|$)/ },
  { vendor: "hunyuan", pattern: /(^|\/)(tencent|hunyuan)(\/|$)/ },
  { vendor: "stepfun", pattern: /(^|\/)stepfun(\/|$)/ },
  { vendor: "wenxin", pattern: /(^|\/)baidu(\/|$)/ },
  { vendor: "cohere", pattern: /(^|\/)cohere(\/|$)/ },
  { vendor: "perplexity", pattern: /(^|\/)perplexity(\/|$)/ },
  { vendor: "nvidia", pattern: /(^|\/)nvidia(\/|$)/ },
  { vendor: "yi", pattern: /(^|\/)01-ai(\/|$)/ },
  { vendor: "baichuan", pattern: /(^|\/)baichuan(\/|$)/ },
  { vendor: "aws", pattern: /(^|\/)(amazon|aws)(\/|$)/ },
];

const PROVIDER_FALLBACKS: Readonly<Record<string, ModelVendorId>> = {
  claude: "claude",
  claudecode: "claude",
  "claude-code": "claude",
  anthropic: "claude",
  codex: "openai",
  openai: "openai",
  gemini: "gemini",
  geminicli: "gemini",
  "gemini-cli": "gemini",
  google: "gemini",
  antigravity: "antigravity",
  "better-paseo-antigravity": "antigravity",
  copilot: "copilot",
  githubcopilot: "copilot",
  "github-copilot": "copilot",
  cursor: "cursor",
  opencode: "opencode",
  devin: "devin",
  "devin-cli": "devin",
  kiro: "kiro",
  pi: "pi",
  omp: "pi",
  "oh-my-pi": "pi",
  ollama: "ollama",
  openrouter: "openrouter",
  deepseek: "deepseek",
  qwen: "qwen",
  grok: "grok",
  xai: "grok",
  "x-ai": "grok",
  kimi: "kimi",
  moonshot: "kimi",
  zhipu: "zai",
  zai: "zai",
  "z-ai": "zai",
  glm: "zai",
  minimax: "minimax",
  doubao: "doubao",
  bytedance: "doubao",
  mistral: "mistral",
  meta: "meta",
  cohere: "cohere",
  perplexity: "perplexity",
  nvidia: "nvidia",
  aws: "aws",
  bedrock: "aws",
};

/**
 * Resolves the official vendor icon id for an agent's model & provider.
 * Model family takes precedence (e.g. `antigravity` running `gemini-4-neon` -> `gemini`;
 * `openrouter/deepseek/deepseek-r1` -> `deepseek`), falling back to provider when the model is unknown.
 * Returns `null` when no bundled official icon matches, so callers can delegate to Paseo's `ProviderIcon`.
 */
export function resolveModelVendor(
  model: string | null | undefined,
  provider: string | null | undefined,
): ModelVendorId | null {
  const rawModel = (model ?? "").trim().toLowerCase();
  if (rawModel) {
    const slashIdx = rawModel.lastIndexOf("/");
    const leaf = slashIdx >= 0 ? rawModel.slice(slashIdx + 1) : rawModel;
    for (const rule of MODEL_LEAF_RULES) {
      if (rule.pattern.test(leaf)) return rule.vendor;
    }
    if (slashIdx >= 0) {
      const prefix = rawModel.slice(0, slashIdx);
      for (const rule of NAMESPACE_RULES) {
        if (rule.pattern.test(prefix)) return rule.vendor;
      }
    }
  }

  const rawProvider = (provider ?? "").trim().toLowerCase();
  if (rawProvider) {
    const direct = PROVIDER_FALLBACKS[rawProvider];
    if (direct) return direct;
    if (rawProvider.includes("antigravity")) return "antigravity";
    if (rawProvider.includes("claude")) return "claude";
    if (rawProvider.includes("codex") || rawProvider.includes("openai")) return "openai";
    if (rawProvider.includes("gemini")) return "gemini";
    if (rawProvider.includes("copilot")) return "copilot";
    if (rawProvider.includes("opencode")) return "opencode";
    if (rawProvider.includes("cursor")) return "cursor";
    if (rawProvider.includes("devin")) return "devin";
    if (rawProvider.includes("kiro")) return "kiro";
  }

  return null;
}

/**
 * Scopes internal `<defs>` gradient/clip IDs per mounted icon instance so multiple cards
 * using the same gradient SVG (e.g. Gemini, Meta, MiniMax) never collide in the DOM.
 */
export function scopeSvgIds(svg: string, uid: string): string {
  if (!svg.includes("url(#")) return svg;
  const suffix = uid.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!suffix) return svg;
  const ids = new Set<string>();
  for (const match of svg.matchAll(/\bid="([^"]+)"/g)) {
    ids.add(match[1]);
  }
  if (!ids.size) return svg;
  let out = svg;
  for (const id of ids) {
    const scoped = `${id}-${suffix}`;
    out = out.split(`id="${id}"`).join(`id="${scoped}"`);
    out = out.split(`url(#${id})`).join(`url(#${scoped})`);
    out = out.split(`href="#${id}"`).join(`href="#${scoped}"`);
  }
  return out;
}
