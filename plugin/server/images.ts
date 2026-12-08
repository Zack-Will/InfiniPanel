/// <reference types="node" />
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  imageExtForMime,
  imageMimeForExt,
  isValidImageId,
  MAX_IMAGE_BASE64_CHARS,
  MAX_IMAGE_BYTES,
  normalizeImageMime,
} from "../shared/images";
import { pluginDataDir, projectStorageKey } from "./store";

function imagesDir(projectId: string): string {
  return join(pluginDataDir(), "images", projectStorageKey(projectId));
}

function stripDataUriPrefix(raw: string): string {
  const trimmed = raw.trim();
  const idx = trimmed.indexOf(";base64,");
  if (trimmed.startsWith("data:") && idx !== -1) {
    return trimmed.slice(idx + ";base64,".length).replace(/\s+/g, "");
  }
  return trimmed.replace(/\s+/g, "");
}

export async function saveProjectImage(input: {
  projectId: string;
  mimeType: string;
  dataBase64: string;
}): Promise<{ imageId: string; mimeType: string; bytes: number }> {
  const mime = normalizeImageMime(input.mimeType);
  if (!mime) {
    throw new Error(`Unsupported image type: ${input.mimeType}`);
  }
  const cleanB64 = stripDataUriPrefix(input.dataBase64);
  if (!cleanB64) {
    throw new Error("Empty image data");
  }
  if (cleanB64.length > MAX_IMAGE_BASE64_CHARS) {
    throw new Error(`Image exceeds ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MB limit`);
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleanB64) || cleanB64.length % 4 !== 0) {
    throw new Error("Invalid base64 image payload");
  }

  const bytes = Buffer.from(cleanB64, "base64");
  if (bytes.length === 0) {
    throw new Error("Empty image payload");
  }
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new Error(`Image exceeds ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MB limit`);
  }

  const hash = createHash("sha256").update(mime).update(":").update(bytes).digest("hex").slice(0, 20);
  const imageId = `img_${hash}`;
  const ext = imageExtForMime(mime);
  const dir = imagesDir(input.projectId);
  const filePath = join(dir, `${imageId}.${ext}`);

  await mkdir(dir, { recursive: true });
  try {
    await access(filePath);
    // Content-addressed duplicate already stored on disk.
    return { imageId, mimeType: mime, bytes: bytes.length };
  } catch {
    // Write atomically so concurrent reads never see a partial file.
  }

  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, bytes, { mode: 0o600 });
    await rename(temp, filePath);
  } finally {
    await rm(temp, { force: true });
  }
  return { imageId, mimeType: mime, bytes: bytes.length };
}

export async function readProjectImage(input: {
  projectId: string;
  imageId: string;
}): Promise<{ imageId: string; mimeType: string; dataBase64: string }> {
  if (!isValidImageId(input.imageId)) {
    throw new Error(`Invalid image id: ${input.imageId}`);
  }
  const dir = imagesDir(input.projectId);
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Image not found: ${input.imageId}`);
    }
    throw error;
  }

  const prefix = `${input.imageId}.`;
  const match = entries.find((name) => name.startsWith(prefix) && !name.endsWith(".tmp"));
  if (!match) {
    throw new Error(`Image not found: ${input.imageId}`);
  }
  const ext = match.slice(prefix.length);
  const mime = imageMimeForExt(ext);
  if (!mime) {
    throw new Error(`Unsupported stored image format: ${ext}`);
  }
  const buf = await readFile(join(dir, match));
  return {
    imageId: input.imageId,
    mimeType: mime,
    dataBase64: buf.toString("base64"),
  };
}
