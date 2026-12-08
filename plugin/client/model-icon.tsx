/**
 * Official AI model & provider brand icons rendered through Paseo's host `<Icon>` / `<ProviderIcon>`.
 * Brand SVGs live in `client/icons/models/*.svg` (sourced from MIT-licensed `@lobehub/icons-static-svg`,
 * normalized for cross-platform Web / iOS / Android rendering and validated against `findSvgIconProblem`).
 */

import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import { memo, useId, useMemo } from "react";
import { resolveModelVendor, scopeSvgIds, type ModelVendorId } from "../shared/model-vendor";
import { isReactComponent } from "./note-markdown";

import antigravitySvg from "./icons/models/antigravity.svg";
import awsSvg from "./icons/models/aws.svg";
import baichuanSvg from "./icons/models/baichuan.svg";
import claudeSvg from "./icons/models/claude.svg";
import cohereSvg from "./icons/models/cohere.svg";
import copilotSvg from "./icons/models/copilot.svg";
import cursorSvg from "./icons/models/cursor.svg";
import deepseekSvg from "./icons/models/deepseek.svg";
import devinSvg from "./icons/models/devin.svg";
import doubaoSvg from "./icons/models/doubao.svg";
import geminiSvg from "./icons/models/gemini.svg";
import gemmaSvg from "./icons/models/gemma.svg";
import grokSvg from "./icons/models/grok.svg";
import hunyuanSvg from "./icons/models/hunyuan.svg";
import kimiSvg from "./icons/models/kimi.svg";
import kiroSvg from "./icons/models/kiro.svg";
import metaSvg from "./icons/models/meta.svg";
import minimaxSvg from "./icons/models/minimax.svg";
import mistralSvg from "./icons/models/mistral.svg";
import nvidiaSvg from "./icons/models/nvidia.svg";
import ollamaSvg from "./icons/models/ollama.svg";
import openaiSvg from "./icons/models/openai.svg";
import opencodeSvg from "./icons/models/opencode.svg";
import openrouterSvg from "./icons/models/openrouter.svg";
import perplexitySvg from "./icons/models/perplexity.svg";
import piSvg from "./icons/models/pi.svg";
import qwenSvg from "./icons/models/qwen.svg";
import sparkSvg from "./icons/models/spark.svg";
import stepfunSvg from "./icons/models/stepfun.svg";
import wenxinSvg from "./icons/models/wenxin.svg";
import yiSvg from "./icons/models/yi.svg";
import zaiSvg from "./icons/models/zai.svg";

export const MODEL_VENDOR_SVGS: Readonly<Record<ModelVendorId, string>> = {
  claude: claudeSvg,
  openai: openaiSvg,
  gemini: geminiSvg,
  gemma: gemmaSvg,
  deepseek: deepseekSvg,
  qwen: qwenSvg,
  grok: grokSvg,
  kimi: kimiSvg,
  zai: zaiSvg,
  minimax: minimaxSvg,
  doubao: doubaoSvg,
  meta: metaSvg,
  mistral: mistralSvg,
  hunyuan: hunyuanSvg,
  stepfun: stepfunSvg,
  wenxin: wenxinSvg,
  cohere: cohereSvg,
  perplexity: perplexitySvg,
  nvidia: nvidiaSvg,
  yi: yiSvg,
  baichuan: baichuanSvg,
  spark: sparkSvg,
  aws: awsSvg,
  antigravity: antigravitySvg,
  copilot: copilotSvg,
  cursor: cursorSvg,
  opencode: opencodeSvg,
  devin: devinSvg,
  kiro: kiroSvg,
  pi: piSvg,
  ollama: ollamaSvg,
  openrouter: openrouterSvg,
};

export const ModelIcon = memo(function ModelIcon({
  model,
  provider,
  hostId,
  size = 13,
  color,
}: {
  model?: string | null;
  provider?: string | null;
  hostId?: string;
  size?: number;
  color: string;
}) {
  const uid = useId();
  const vendor = resolveModelVendor(model, provider);
  const svgIcon = useMemo(() => {
    if (!vendor) return null;
    const raw = MODEL_VENDOR_SVGS[vendor];
    if (!raw) return null;
    return { svg: scopeSvgIds(raw, uid) };
  }, [vendor, uid]);

  if (svgIcon) {
    return <Icon icon={svgIcon} size={size} color={color} />;
  }
  if (provider && isReactComponent(ProviderIcon)) {
    return <ProviderIcon provider={provider} hostId={hostId} size={size} color={color} />;
  }
  return <Icon name="Bot" size={size} color={color} />;
});
