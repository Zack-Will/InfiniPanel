/**
 * Shared content-aware card sizing & non-overlapping slot placement helpers.
 * Kept pure in `shared/` (no React or Node imports) so server tools (Sidecar, Master, Worker)
 * and client canvas layout compute identical card dimensions and spacing.
 */

import { computeImageCardSize } from "./images";
import { parseMarkdownBlocks } from "./markdown";
import type { Card, CardKind, Point } from "./model";

export const CARD_SIZE: Record<CardKind, { w: number; h: number }> = {
  note: { w: 248, h: 124 },
  link: { w: 248, h: 86 },
  todo: { w: 248, h: 78 },
  file: { w: 248, h: 80 },
  image: { w: 280, h: 220 },
};

/** Uniform default size for non-image cards inside a workspace (280×120, matching Main session row height). */
export const WORKSPACE_CARD_SIZE = { w: 280, h: 120 } as const;

/** Vertical breathing gap between stacked cards in a column (px). */
export const CARD_GAP = 16;

/** Upper bound for unresized Markdown note auto-layout height; longer notes clip cleanly & expand on hover. */
export const MAX_AUTO_NOTE_H = 300;

export type CardSizeInput = Pick<Card, "kind" | "text"> &
  Partial<Pick<Card, "title" | "url" | "filePath" | "size" | "imageWidth" | "imageHeight">>;

function visualUnits(str: string): number {
  let units = 0;
  for (const ch of str) {
    const code = ch.codePointAt(0) ?? 0;
    // CJK ideographs, fullwidth punctuation, and emoji occupy ~1.85x the width of an average Latin glyph.
    units += code > 0x2e7f ? 1.85 : 1;
  }
  return units;
}

function wrappedLines(text: string, innerWidthPx: number, unitPx = 7.2): number {
  const raw = text.trim();
  if (!raw) return 0;
  const maxUnits = Math.max(8, innerWidthPx / unitPx);
  let total = 0;
  for (const line of raw.split("\n")) {
    const u = visualUnits(line.trim());
    total += Math.max(1, Math.ceil(u / maxUnits));
  }
  return total;
}

function estimateMarkdownHeight(text: string, innerWidthPx: number): number {
  const blocks = parseMarkdownBlocks(text);
  if (blocks.length === 0) return 22;
  let total = 0;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (i > 0) total += 5;
    switch (b.type) {
      case "heading": {
        const lh = b.level === 1 ? 21 : b.level === 2 ? 19.5 : 18;
        const unitPx = b.level === 1 ? 8.6 : b.level === 2 ? 7.8 : 7.3;
        total += Math.max(1, wrappedLines(b.text, innerWidthPx, unitPx)) * lh + 4;
        break;
      }
      case "paragraph": {
        for (const line of b.lines) {
          total += Math.max(1, wrappedLines(line, innerWidthPx, 7.2)) * 18;
        }
        break;
      }
      case "list": {
        for (const item of b.items) {
          const itemW = Math.max(116, innerWidthPx - 18 - item.indent * 12);
          total += Math.max(1, wrappedLines(item.text, itemW, 7.2)) * 18 + 3;
        }
        break;
      }
      case "blockquote": {
        for (const line of b.lines) {
          total += Math.max(1, wrappedLines(line, Math.max(120, innerWidthPx - 16), 7.2)) * 18;
        }
        total += 8;
        break;
      }
      case "code": {
        const lineCount = Math.max(1, b.code.split("\n").length);
        total += lineCount * 16 + 14;
        break;
      }
      case "table": {
        total += (1 + b.rows.length) * 22 + 8;
        break;
      }
      case "hr": {
        total += 10;
        break;
      }
    }
  }
  return total;
}

/**
 * Estimates a card's rendered bounding box from explicit `card.size`, image dimensions, or text content.
 * Matches `CardView` typography & line-clamping closely so cards stack without colliding or clipping prematurely.
 */
export function estimateCardSize(card: CardSizeInput): { w: number; h: number } {
  if (card.size && card.size.w >= 140 && card.size.h >= 48) {
    return { w: Math.round(card.size.w), h: Math.round(card.size.h) };
  }
  if (card.kind === "image") {
    if (card.imageWidth && card.imageHeight) {
      return computeImageCardSize(card.imageWidth, card.imageHeight, { hasCaption: Boolean(card.text.trim()) });
    }
    return { ...CARD_SIZE.image };
  }

  const base = CARD_SIZE[card.kind] ?? CARD_SIZE.note;
  if (card.kind === "todo") {
    // 248 width - 20 padding - 25 checkbox & gap - 5 border cushion = ~198px text track.
    const titleH = card.title?.trim() ? 20 : 0;
    const lines = Math.min(3, Math.max(1, wrappedLines(card.text, 198, 7.3)));
    const h = 54 + titleH + lines * 18 + 6;
    return { w: base.w, h: Math.max(base.h, Math.ceil(h)) };
  }

  if (card.kind === "link") {
    const titleH = card.title?.trim() ? 20 : 0;
    const lines = Math.min(2, Math.max(1, wrappedLines(card.text || card.url || "", 224, 7.2)));
    const urlH = card.url?.trim() ? 20 : 0;
    const h = 52 + titleH + lines * 18 + urlH + 6;
    return { w: base.w, h: Math.max(base.h, Math.ceil(h)) };
  }

  if (card.kind === "file") {
    const hasDesc = Boolean(card.filePath && card.text.trim() && card.text.trim() !== card.filePath.trim());
    const descLines = hasDesc ? Math.min(2, Math.max(1, wrappedLines(card.text, 224, 6.8))) : 0;
    const h = 52 + 20 + descLines * 16 + 6;
    return { w: base.w, h: Math.max(base.h, Math.ceil(h)) };
  }

  // Sticky note (Markdown).
  const titleH = card.title?.trim() ? 22 : 0;
  const bodyH = card.text.trim() ? estimateMarkdownHeight(card.text, 224) : 22;
  const rawH = 58 + titleH + bodyH + 6;
  return {
    w: base.w,
    h: Math.ceil(Math.max(base.h, Math.min(MAX_AUTO_NOTE_H, rawH))),
  };
}

/**
 * Returns a workspace card's rendered bounding box:
 * - Honors explicit user-dragged `card.size`.
 * - Preserves aspect ratio for image cards.
 * - Standardizes unresized note/todo/link/file cards to match Main session cards (304×120);
 *   longer content clips cleanly and expands smoothly on hover/select.
 */
export function workspaceCardSize(card: CardSizeInput): { w: number; h: number } {
  if (card.size && card.size.w >= 140 && card.size.h >= 48) {
    return { w: Math.round(card.size.w), h: Math.round(card.size.h) };
  }
  if (card.kind === "image") {
    if (card.imageWidth && card.imageHeight) {
      return computeImageCardSize(card.imageWidth, card.imageHeight, { hasCaption: Boolean(card.text.trim()) });
    }
    return { ...CARD_SIZE.image };
  }
  return { ...WORKSPACE_CARD_SIZE };
}

/**
 * Determines whether a workspace card has a user-pinned lane coordinate (opts out of the auto bottom grid).
 * Legacy auto-placed cards (Master/Sidecar/User "+") always had `pos.x === 0` with `pinnedPos === undefined`,
 * so they seamlessly join the horizontal bottom grid without migration.
 */
export function isCustomWorkspaceCardPos(card: Pick<Card, "pos" | "pinnedPos">): boolean {
  if (card.pinnedPos === true) return true;
  if (card.pinnedPos === false) return false;
  return card.pos.x > 0;
}

export type PlacedCardLike = CardSizeInput & { pos: Point };

/**
 * Finds the first non-overlapping vertical slot in the column starting at `origin`,
 * accounting for the true estimated bounding boxes of all existing cards in that space.
 */
export function nextCardSlot(
  existing: readonly PlacedCardLike[],
  origin: Point,
  newSize: { w: number; h: number },
  gap = CARD_GAP,
  sizeOf: (card: CardSizeInput) => { w: number; h: number } = estimateCardSize,
): Point {
  const colBoxes = existing
    .map((c) => {
      const s = sizeOf(c);
      return { x: c.pos.x, y: c.pos.y, w: s.w, h: s.h };
    })
    .filter((b) => origin.x < b.x + b.w && origin.x + newSize.w > b.x)
    .sort((a, b) => a.y - b.y);

  let y = Math.round(origin.y);
  for (const box of colBoxes) {
    if (y + newSize.h + gap <= box.y) break;
    if (y < box.y + box.h + gap) {
      y = Math.ceil(box.y + box.h + gap);
    }
  }
  return { x: Math.round(origin.x), y };
}

/**
 * Computes updates to return all unlocked cards in a workspace back to the clean horizontal auto-flow grid,
 * preserving locked cards untouched.
 * Returns a map of `cardId -> { pos, pinnedPos: false }` only for cards that need updating.
 */
export function arrangeWorkspaceCardPositions(
  cards: readonly Card[],
  workspaceId: string,
  gap = CARD_GAP,
): Record<string, Point> {
  const inWs = cards.filter((c) => c.workspaceId === workspaceId);
  if (inWs.length === 0) return {};

  const locked = inWs.filter((c) => Boolean(c.locked));
  const unlocked = inWs
    .filter((c) => !c.locked)
    .sort(
      (a, b) =>
        Math.max(0, a.pos.y) - Math.max(0, b.pos.y) ||
        Math.max(0, a.pos.x) - Math.max(0, b.pos.x) ||
        a.createdAt.localeCompare(b.createdAt),
    );

  const placed: PlacedCardLike[] = locked.map((c) => ({ ...c, pos: { x: Math.max(0, c.pos.x), y: Math.max(0, c.pos.y) } }));
  const updates: Record<string, Point> = {};

  for (const card of unlocked) {
    const size = workspaceCardSize(card);
    const nextPos = nextCardSlot(placed, { x: 0, y: 0 }, size, gap, workspaceCardSize);
    placed.push({ ...card, pos: nextPos });
    if (card.pinnedPos || Math.round(card.pos.x) !== nextPos.x || Math.round(card.pos.y) !== nextPos.y) {
      updates[card.id] = nextPos;
    }
  }

  return updates;
}
