import type { AgentView } from "../shared/model";

/** `claude-opus-5-5` → `Opus 5.5`, `gpt-6.1-sol` → `GPT-6.1-Sol`, `gemini-4-neon` → `Gemini 4 Neon`. */
export function prettyModel(model: string | null, provider: string): string {
  if (!model) return provider;
  const clean = model.includes("/") ? model.slice(model.lastIndexOf("/") + 1) : model;
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d+))?/i.exec(clean);
  if (claude) {
    const family = claude[1][0].toUpperCase() + claude[1].slice(1);
    return `${family} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
  }
  if (/^gpt-/i.test(clean)) {
    return clean
      .split("-")
      .map((part, i) => (i === 0 ? "GPT" : /^\d/.test(part) ? part : part[0].toUpperCase() + part.slice(1)))
      .join("-");
  }
  if (/^gemini-/i.test(clean)) {
    return clean
      .split("-")
      .map((part, i) => (i === 0 ? "Gemini" : /^\d/.test(part) ? part : part[0].toUpperCase() + part.slice(1)))
      .join(" ");
  }
  return clean;
}

export function modelLabel(agent: AgentView): string {
  const model = prettyModel(agent.model, agent.provider);
  return agent.thinking ? `${model} · ${agent.thinking}` : model;
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function clock(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function dateTime(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** `14m 48s`, `1h 25m`, `2d 3h`. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** `just now` / `刚刚`, `21m`, `3h`, `2d`. */
export function ago(iso: string, isZh = true, now = Date.now()): string {
  const s = Math.floor((now - Date.parse(iso)) / 1000);
  if (s < 60) return isZh ? "刚刚" : "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export function attentionText(agent: AgentView, isZh = true): string | null {
  if (agent.pendingPermissions > 0) return isZh ? `等待权限 ${agent.pendingPermissions}` : `Approval ${agent.pendingPermissions}`;
  if (agent.requiresAttention && agent.attentionReason === "error") return isZh ? "出错" : "Error";
  if (agent.requiresAttention && agent.attentionReason === "permission") return isZh ? "等待权限" : "Approval";
  return null;
}
