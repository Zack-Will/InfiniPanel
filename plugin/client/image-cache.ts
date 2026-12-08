import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { toDataUri } from "../shared/images";
import { imageGetRpc } from "../shared/model";

const MAX_CACHE_ENTRIES = 200;
const uriCache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

function cacheKey(projectId: string, imageId: string): string {
  return `${projectId}::${imageId}`;
}

export function primeImageCache(projectId: string, imageId: string, dataUri: string): void {
  const key = cacheKey(projectId, imageId);
  if (uriCache.has(key)) uriCache.delete(key);
  uriCache.set(key, dataUri);
  while (uriCache.size > MAX_CACHE_ENTRIES) {
    const oldest = uriCache.keys().next().value;
    if (oldest !== undefined) uriCache.delete(oldest);
    else break;
  }
}

export function getCachedImageUri(projectId: string, imageId: string): string | null {
  return uriCache.get(cacheKey(projectId, imageId)) ?? null;
}

function isSafeImageUrl(url: string | null | undefined): string | null {
  const trimmed = (url ?? "").trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed) || /^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

/**
 * Resolves a card's displayable image URI (from in-memory cache, server asset RPC, or external URL).
 * Deduplicates concurrent fetches for the same imageId and renders cached uploads synchronously on frame 1.
 */
export function useCardImageUri(
  projectId: string,
  imageId: string | null | undefined,
  fallbackUrl: string | null | undefined,
): { uri: string | null; loading: boolean; error: boolean } {
  const getImage = useRpc(imageGetRpc);
  const external = !imageId ? isSafeImageUrl(fallbackUrl) : null;
  const cached = imageId && projectId ? getCachedImageUri(projectId, imageId) : null;

  const [state, setState] = useState<{ key: string; uri: string | null; loading: boolean; error: boolean }>(() => {
    if (cached) return { key: cacheKey(projectId, imageId!), uri: cached, loading: false, error: false };
    if (external) return { key: external, uri: external, loading: false, error: false };
    return { key: imageId ? cacheKey(projectId, imageId) : "", uri: null, loading: Boolean(imageId && projectId), error: false };
  });

  useEffect(() => {
    if (!imageId || !projectId) {
      setState({ key: external ?? "", uri: external, loading: false, error: false });
      return;
    }
    const key = cacheKey(projectId, imageId);
    const hit = uriCache.get(key);
    if (hit) {
      setState({ key, uri: hit, loading: false, error: false });
      return;
    }

    let canceled = false;
    setState({ key, uri: null, loading: true, error: false });

    let promise = inflight.get(key);
    if (!promise) {
      promise = getImage({ projectId, imageId })
        .then((res) => {
          const dataUri = toDataUri(res.mimeType, res.dataBase64);
          primeImageCache(projectId, imageId, dataUri);
          return dataUri;
        })
        .finally(() => {
          inflight.delete(key);
        });
      inflight.set(key, promise);
    }

    promise
      .then((dataUri) => {
        if (!canceled) setState({ key, uri: dataUri, loading: false, error: false });
      })
      .catch(() => {
        if (!canceled) setState({ key, uri: null, loading: false, error: true });
      });

    return () => {
      canceled = true;
    };
  }, [projectId, imageId, external, getImage]);

  if (cached) return { uri: cached, loading: false, error: false };
  if (external) return { uri: external, loading: false, error: false };
  const expectedKey = imageId && projectId ? cacheKey(projectId, imageId) : "";
  if (state.key !== expectedKey) {
    return { uri: null, loading: Boolean(imageId && projectId), error: false };
  }
  return { uri: state.uri, loading: state.loading, error: state.error };
}
