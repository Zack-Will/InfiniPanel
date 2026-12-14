/**
 * Pure, cross-platform CJK + ASCII semantic/fuzzy deduplication for Sidecar patrol findings.
 * Zero React / DOM / Node dependencies so server/sidecar, server/inbox, and tests share exact rules.
 */

export interface SidecarCandidate {
  id?: string;
  title: string;
  detail: string;
  agentId?: string | null;
  workspaceId?: string | null;
  topicKey?: string | null;
}

export interface SidecarTrackedItem {
  id?: string;
  title: string;
  detail?: string;
  agentId?: string | null;
  workspaceId?: string | null;
  topicKey?: string | null;
  sourceKind: "history" | "board_card" | "markdown_task" | "inbox";
  done?: boolean;
}

const ASCII_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "this", "that", "into", "have", "been",
  "will", "need", "needs", "pending", "todo", "done", "false", "true", "null",
  "none", "agent", "master", "sidecar", "idle", "running", "error", "warn",
  "info", "action", "http", "https", "card", "board", "check", "update",
]);

/** Boilerplate status/approval phrases that vary across LLM paraphrases without changing the topic. */
const FILLER_PHRASES_RE =
  /来源卡片|来源对话|done\s*:\s*(?:false|true)|等待用户批准|等待批准|等你批准|等待用户确认|等待确认|等你确认|等你拍板|等待拍板|需用户表态|需要用户表态|需用户确认|需要用户确认|需用户重测|需要用户重测|需用户选择|需要用户选择|尚未核实|尚未执行|尚未修改|未闭环|未核实|未执行|未处理|待处理|待确认|待拍板|待定|待实测|待修复|待核实|修复方案|建议顺序|只读核对|核实/g;

/** Single-char Chinese glue/function words stripped before CJK bigram extraction. */
const CJK_GLUE_RE = /[的了在是与和及把将对仍已未需要待请为中上下后前]/g;

/** Match ISO dates, MM-DD dates, HH:MM timestamps, and UUID fragments so unrelated same-day items don't collide. */
const DATE_OR_TIME_RE = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}-\d{1,2}|\d{1,2}:\d{2}(?::\d{2})?z?)\b/g;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;

export function normalizePlain(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

export function normalizeTopicKey(key: string | null | undefined): string | null {
  if (!key) return null;
  const cleaned = key
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9\p{Script=Han}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.length >= 2 ? cleaned : null;
}

/** Extract high-signal ASCII identifiers and CJK bigrams after stripping dates, UUIDs, and status boilerplate. */
export function extractSemanticTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const cleaned = normalizePlain(text)
    .replace(UUID_RE, " ")
    .replace(DATE_OR_TIME_RE, " ")
    .replace(FILLER_PHRASES_RE, " ");

  for (const m of cleaned.matchAll(/[a-z0-9][a-z0-9._-]{1,}/g)) {
    const word = m[0].replace(/^[._-]+|[._-]+$/g, "");
    if (word.length < 2 || /^\d+$/.test(word) || ASCII_STOPWORDS.has(word)) continue;
    tokens.add(word);
  }

  for (const m of cleaned.matchAll(/[\p{Script=Han}]+/gu)) {
    const compact = m[0].replace(CJK_GLUE_RE, "");
    if (compact.length < 2) continue;
    for (let i = 0; i < compact.length - 1; i++) {
      tokens.add(compact.slice(i, i + 2));
    }
  }
  return tokens;
}

function leadingClause(title: string): string {
  const parts = title.split(/[：:，,；;（(—–|·]/);
  for (const p of parts) {
    const trimmed = p.trim();
    if (trimmed.length >= 2) return trimmed;
  }
  return title.trim();
}

function tokenOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): {
  shared: number;
  containment: number;
  dice: number;
} {
  if (a.size === 0 || b.size === 0) return { shared: 0, containment: 0, dice: 0 };
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const t of small) {
    if (large.has(t)) shared++;
  }
  return {
    shared,
    containment: shared / Math.min(a.size, b.size),
    dice: (2 * shared) / (a.size + b.size),
  };
}

function extractQuotedTitles(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/[「『《]([^」』》]{2,120})[」』》]/g)) {
    const inner = m[1].trim();
    if (inner) out.push(inner);
  }
  return out;
}

function isScopeCompatible(a: { agentId?: string | null; workspaceId?: string | null }, b: SidecarTrackedItem): boolean {
  if (a.agentId && b.agentId && a.agentId === b.agentId) return true;
  if (a.workspaceId && b.workspaceId && a.workspaceId === b.workspaceId) return true;
  // Free cards (workspaceId == null) on the global canvas can still track workspace findings
  if (b.sourceKind === "board_card" && !b.workspaceId) return true;
  return false;
}

export interface DuplicateMatch {
  reason: "id" | "topic_key" | "exact_title" | "card_echo" | "subject_clause" | "title_fuzzy" | "combined_fuzzy";
  matchedTitle: string;
  sourceKind: SidecarTrackedItem["sourceKind"];
}

/**
 * Checks whether a Sidecar candidate finding duplicates an already-reported finding or tracked board card.
 * Designed to catch LLM paraphrasing & card-citation echo loops while preserving genuinely distinct items.
 */
export function findDuplicateMatch(
  candidate: SidecarCandidate,
  tracked: readonly SidecarTrackedItem[],
): DuplicateMatch | null {
  const candTitleNorm = normalizePlain(candidate.title);
  const candDetailNorm = normalizePlain(candidate.detail);
  const candTopic = normalizeTopicKey(candidate.topicKey);
  const candTitleTokens = extractSemanticTokens(candidate.title);
  const candLeadTokens = extractSemanticTokens(leadingClause(candidate.title));
  const candCombinedTokens = extractSemanticTokens(`${candidate.title} ${candidate.detail}`);
  const detailCitesBoardCardPrimary = /^\s*(?:来源|对应|来自)?卡片\s*[「『《"']/i.test(candidate.detail);
  const quotedInDetail = extractQuotedTitles(candidate.detail);

  for (const item of tracked) {
    if (candidate.id && item.id && candidate.id === item.id) {
      return { reason: "id", matchedTitle: item.title, sourceKind: item.sourceKind };
    }

    const sameAgent = Boolean(candidate.agentId && item.agentId && candidate.agentId === item.agentId);
    const sameWs = Boolean(candidate.workspaceId && item.workspaceId && candidate.workspaceId === item.workspaceId);
    if (!isScopeCompatible(candidate, item)) continue;
    const strictFreeCard = !sameAgent && !sameWs;

    // 1. Stable topicKey match (within same agent/workspace)
    const itemTopic = normalizeTopicKey(item.topicKey);
    if (!strictFreeCard && candTopic && itemTopic && candTopic === itemTopic) {
      return { reason: "topic_key", matchedTitle: item.title, sourceKind: item.sourceKind };
    }

    // 2. Exact normalized title or detail match
    const itemTitleNorm = normalizePlain(item.title);
    if (itemTitleNorm && itemTitleNorm === candTitleNorm) {
      return { reason: "exact_title", matchedTitle: item.title, sourceKind: item.sourceKind };
    }
    if (!strictFreeCard && item.detail && candDetailNorm && normalizePlain(item.detail) === candDetailNorm) {
      return { reason: "exact_title", matchedTitle: item.title, sourceKind: item.sourceKind };
    }

    const itemTitleTokens = extractSemanticTokens(item.title);

    // 3. Card-citation echo detector: kills the loop where Sidecar re-reports an existing board card as a "new finding"
    if (item.sourceKind === "board_card" || item.sourceKind === "markdown_task") {
      if (detailCitesBoardCardPrimary) {
        // Primary evidence is literally an existing board card ("来源卡片「...」")!
        for (const quoted of quotedInDetail) {
          const qNorm = normalizePlain(quoted);
          if (qNorm === itemTitleNorm || itemTitleNorm.includes(qNorm) || qNorm.includes(itemTitleNorm)) {
            return { reason: "card_echo", matchedTitle: item.title, sourceKind: item.sourceKind };
          }
          const qOv = tokenOverlap(extractSemanticTokens(quoted), itemTitleTokens);
          if (qOv.shared >= 2 && qOv.containment >= 0.65) {
            return { reason: "card_echo", matchedTitle: item.title, sourceKind: item.sourceKind };
          }
        }
      }
    }

    // 4. Leading subject-clause match (e.g. "kwrt tailscaled 版本不一致，…" vs "kwrt tailscaled 版本不一致，…")
    const itemLeadTokens = extractSemanticTokens(leadingClause(item.title));
    const leadOv = tokenOverlap(candLeadTokens, itemLeadTokens);
    if (!strictFreeCard && leadOv.shared >= 3 && leadOv.containment >= 0.78) {
      return { reason: "subject_clause", matchedTitle: item.title, sourceKind: item.sourceKind };
    }

    // 5. Title fuzzy token overlap (handles missing particles like "的", rephrased status suffixes, etc.)
    const titleOv = tokenOverlap(candTitleTokens, itemTitleTokens);
    if (strictFreeCard) {
      if (titleOv.shared >= 3 && titleOv.containment >= 0.78 && titleOv.dice >= 0.62) {
        return { reason: "title_fuzzy", matchedTitle: item.title, sourceKind: item.sourceKind };
      }
      continue;
    }
    if (titleOv.shared >= 3 && (titleOv.containment >= 0.58 || titleOv.dice >= 0.52)) {
      return { reason: "title_fuzzy", matchedTitle: item.title, sourceKind: item.sourceKind };
    }

    // 6. Combined title + detail overlap (requires title subject anchor >= 2 shared tokens to avoid false positives!)
    if (titleOv.shared >= 2 && item.detail) {
      const itemCombinedTokens = extractSemanticTokens(`${item.title} ${item.detail}`);
      const combOv = tokenOverlap(candCombinedTokens, itemCombinedTokens);
      if (combOv.shared >= 6 && (combOv.containment >= 0.45 || combOv.dice >= 0.4)) {
        return { reason: "combined_fuzzy", matchedTitle: item.title, sourceKind: item.sourceKind };
      }
    }
  }

  return null;
}

/** Filter out findings that duplicate tracked items OR earlier findings within the same patrol batch. */
export function deduplicateFindings<T extends SidecarCandidate>(
  candidates: readonly T[],
  tracked: readonly SidecarTrackedItem[],
): { unique: T[]; dropped: Array<{ candidate: T; match: DuplicateMatch }> } {
  const pool: SidecarTrackedItem[] = [...tracked];
  const unique: T[] = [];
  const dropped: Array<{ candidate: T; match: DuplicateMatch }> = [];

  for (const candidate of candidates) {
    const match = findDuplicateMatch(candidate, pool);
    if (match) {
      dropped.push({ candidate, match });
      continue;
    }
    unique.push(candidate);
    pool.push({
      id: candidate.id,
      title: candidate.title,
      detail: candidate.detail,
      agentId: candidate.agentId,
      workspaceId: candidate.workspaceId,
      topicKey: candidate.topicKey,
      sourceKind: "history",
    });
  }

  return { unique, dropped };
}
