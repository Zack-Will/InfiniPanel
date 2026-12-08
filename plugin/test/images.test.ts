import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  computeImageCardSize,
  IMAGE_CARD_CHROME_H,
  IMAGE_CARD_PAD_X,
  isValidImageId,
  MAX_IMAGE_BYTES,
  normalizeImageMime,
  stripImageExtension,
  toDataUri,
} from "../shared/images";
import { BoardSchema, CardSchema, emptyBoard } from "../shared/model";
import { computeLayout } from "../client/layout";
import { readProjectImage, saveProjectImage } from "../server/images";

// 1. MIME normalization & extension fallback
assert.equal(normalizeImageMime("image/png"), "image/png");
assert.equal(normalizeImageMime("IMAGE/JPG; charset=utf-8"), "image/jpeg");
assert.equal(normalizeImageMime("", "diagram.webp"), "image/webp");
assert.equal(normalizeImageMime("application/octet-stream", "shot.PNG"), "image/png");
assert.equal(normalizeImageMime("application/pdf", "paper.pdf"), null);
assert.equal(normalizeImageMime("image/svg+xml", "icon.svg"), null);

assert.equal(stripImageExtension("architecture.png"), "architecture");
assert.equal(stripImageExtension("Photo.JPEG"), "Photo");
assert.equal(stripImageExtension("no-ext"), "no-ext");

// 2. Aspect-ratio card sizing
{
  // Landscape 16:9
  const land = computeImageCardSize(1920, 1080);
  assert.ok(land.w >= 280 && land.w <= 400);
  const imgRatio = (land.w - IMAGE_CARD_PAD_X) / (land.h - IMAGE_CARD_CHROME_H);
  assert.ok(Math.abs(imgRatio - 16 / 9) < 0.08, `Expected ~16:9, got ${imgRatio}`);

  // Portrait 9:16
  const port = computeImageCardSize(900, 1600);
  assert.ok(port.h > port.w);
  const portRatio = (port.w - IMAGE_CARD_PAD_X) / (port.h - IMAGE_CARD_CHROME_H);
  assert.ok(Math.abs(portRatio - 9 / 16) < 0.08, `Expected ~9:16, got ${portRatio}`);

  // Caption adds vertical space
  const withCap = computeImageCardSize(1200, 800, { hasCaption: true });
  const withoutCap = computeImageCardSize(1200, 800, { hasCaption: false });
  assert.equal(withCap.w, withoutCap.w);
  assert.ok(withCap.h > withoutCap.h);

  // Fallback when dimensions missing
  assert.deepEqual(computeImageCardSize(null, null), { w: 280, h: 220 });
}

// 3. Schema + layout support for kind === "image"
{
  const card = CardSchema.parse({
    id: "c_img1",
    kind: "image",
    title: "System diagram",
    text: "Key architecture overview",
    url: null,
    filePath: null,
    imageId: "img_0123456789abcdef0123",
    imageWidth: 1600,
    imageHeight: 900,
    done: false,
    workspaceId: null,
    agentId: null,
    pos: { x: 100, y: 200 },
    createdBy: "user",
    createdAt: "2026-12-09T00:00:00Z",
    updatedAt: "2026-12-09T00:00:00Z",
  });
  assert.equal(card.kind, "image");
  assert.equal(isValidImageId(card.imageId), true);

  const board = BoardSchema.parse({ ...emptyBoard("prj_img", []), cards: [card] });
  const layout = computeLayout(board, {
    project: { id: "prj_img", name: "Img", rootPath: "/p", kind: "git" },
    workspaces: [],
    agents: [],
    boardRevision: 1,
    fetchedAt: "",
  });
  assert.equal(layout.cards.length, 1);
  assert.ok(layout.cards[0].rect.w > layout.cards[0].rect.h);
}

// 4. Server image store: save, deduplicate, read, reject traversal/invalid/oversize
async function testServerImageStore() {
  const prevHome = process.env.PASEO_HOME;
  const tempHome = await mkdtemp(join(tmpdir(), "infinipanel-img-test-"));
  process.env.PASEO_HOME = tempHome;
  try {
    // Minimal 1x1 transparent PNG
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const projectId = "/tmp/demo-project";

    const first = await saveProjectImage({ projectId, mimeType: "image/png", dataBase64: pngBase64 });
    assert.ok(isValidImageId(first.imageId));
    assert.equal(first.mimeType, "image/png");
    assert.ok(first.bytes > 0);

    // Deduplication with data URI prefix returns identical imageId
    const second = await saveProjectImage({
      projectId,
      mimeType: "image/png",
      dataBase64: toDataUri("image/png", pngBase64),
    });
    assert.equal(second.imageId, first.imageId);

    // Read back exact bytes
    const loaded = await readProjectImage({ projectId, imageId: first.imageId });
    assert.equal(loaded.imageId, first.imageId);
    assert.equal(loaded.mimeType, "image/png");
    assert.equal(loaded.dataBase64, pngBase64);

    // Project isolation: another project cannot read this project's image
    await assert.rejects(() => readProjectImage({ projectId: "/tmp/other-project", imageId: first.imageId }), /Image not found/);

    // Invalid image id / path traversal rejected
    await assert.rejects(() => readProjectImage({ projectId, imageId: "../etc/passwd" }), /Invalid image id/);

    // Unsupported MIME rejected
    await assert.rejects(() => saveProjectImage({ projectId, mimeType: "image/svg+xml", dataBase64: pngBase64 }), /Unsupported image type/);

    // Oversized payload rejected
    const oversized = Buffer.alloc(MAX_IMAGE_BYTES + 16, 1).toString("base64");
    await assert.rejects(() => saveProjectImage({ projectId, mimeType: "image/png", dataBase64: oversized }), /exceeds/);
  } finally {
    if (prevHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = prevHome;
    await rm(tempHome, { recursive: true, force: true });
  }
}

testServerImageStore()
  .then(() => {
    console.log("images.test.ts passed");
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
