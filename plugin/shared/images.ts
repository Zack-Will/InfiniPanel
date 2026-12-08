/**
 * Shared image card validation, MIME helpers, and aspect-ratio sizing math.
 * Pure TypeScript (zero DOM / Node / React imports) so both client and server share one contract.
 */

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MiB raw binary limit per image asset
export const MAX_IMAGE_BASE64_CHARS = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 16;

export const IMAGE_ID_RE = /^img_[a-f0-9]{20}$/;

export const ALLOWED_IMAGE_MIMES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
] as const;

export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIMES)[number];

const MIME_TO_EXT: Record<AllowedImageMime, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
};

const EXT_TO_MIME: Record<string, AllowedImageMime> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

export function normalizeImageMime(mime: string | null | undefined, filename?: string | null): AllowedImageMime | null {
  const cleaned = (mime ?? "").trim().toLowerCase().split(";")[0]?.trim() ?? "";
  if (cleaned === "image/jpg") return "image/jpeg";
  if ((ALLOWED_IMAGE_MIMES as readonly string[]).includes(cleaned)) {
    return cleaned as AllowedImageMime;
  }
  if (filename) {
    const dot = filename.lastIndexOf(".");
    if (dot > 0) {
      const ext = filename.slice(dot + 1).toLowerCase();
      if (ext in EXT_TO_MIME) return EXT_TO_MIME[ext];
    }
  }
  return null;
}

export function imageExtForMime(mime: AllowedImageMime): string {
  return MIME_TO_EXT[mime];
}

export function imageMimeForExt(ext: string): AllowedImageMime | null {
  return EXT_TO_MIME[ext.toLowerCase()] ?? null;
}

export function isValidImageId(id: string | null | undefined): id is string {
  return typeof id === "string" && IMAGE_ID_RE.test(id);
}

export function toDataUri(mimeType: string, dataBase64: string): string {
  return `data:${mimeType};base64,${dataBase64}`;
}

export function stripImageExtension(filename: string | null | undefined): string {
  const trimmed = (filename ?? "").trim();
  if (!trimmed) return "";
  return trimmed.replace(/\.(png|jpe?g|webp|gif|avif)$/i, "").slice(0, 80);
}

/** Vertical chrome (padding + header row) inside an image card outside the image frame itself. */
export const IMAGE_CARD_CHROME_H = 42;
export const IMAGE_CARD_PAD_X = 12;

/**
 * Computes a comfortable initial canvas card size preserving the image's natural aspect ratio.
 */
export function computeImageCardSize(
  naturalWidth?: number | null,
  naturalHeight?: number | null,
  options?: { hasCaption?: boolean },
): { w: number; h: number } {
  const extraH = options?.hasCaption ? 26 : 0;
  if (!naturalWidth || !naturalHeight || naturalWidth <= 0 || naturalHeight <= 0) {
    return { w: 280, h: 220 + extraH };
  }
  const ratio = naturalWidth / naturalHeight;
  const minW = 200;
  const maxW = 400;
  const minImgH = 110;
  const maxImgH = 380;

  let imgW: number;
  if (ratio >= 1.25) {
    imgW = Math.min(340, Math.max(240, naturalWidth));
  } else if (ratio >= 0.8) {
    imgW = Math.min(280, Math.max(220, naturalWidth));
  } else {
    imgW = Math.min(240, Math.max(200, naturalWidth));
  }
  imgW = Math.max(minW - IMAGE_CARD_PAD_X, Math.min(maxW - IMAGE_CARD_PAD_X, imgW));
  let imgH = imgW / ratio;

  if (imgH > maxImgH) {
    imgH = maxImgH;
    imgW = Math.max(minW - IMAGE_CARD_PAD_X, Math.min(maxW - IMAGE_CARD_PAD_X, imgH * ratio));
  } else if (imgH < minImgH) {
    imgH = minImgH;
    imgW = Math.max(minW - IMAGE_CARD_PAD_X, Math.min(maxW - IMAGE_CARD_PAD_X, imgH * ratio));
  }

  return {
    w: Math.round(imgW + IMAGE_CARD_PAD_X),
    h: Math.round(imgH + IMAGE_CARD_CHROME_H + extraH),
  };
}
