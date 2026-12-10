import type { createPublicReader, PublicPage } from "./historical-research/evidence";

type Reader = ReturnType<typeof createPublicReader>;

/** Warm only the transport, so a later company's pages cannot affect the current dossier. */
export function createProPrefetch(read: Reader, signal: AbortSignal, verified: ReadonlyMap<string,PublicPage>) {
  const active = new Map<string,Promise<PublicPage>>();
  const warmed = new Map<string,Promise<PublicPage>>();
  let background = 0;

  const load = (url: string, deadline: AbortSignal) => {
    const pending = active.get(url);
    if (pending) return pending;
    const next = Promise.resolve().then(() => read(url, deadline, true)).finally(() => active.delete(url));
    active.set(url,next);
    return next;
  };

  const reader: Reader = async (url, deadline, namedChannels = true) => {
    deadline.throwIfAborted();
    if (!namedChannels) return read(url,deadline,false);
    const prefetched = warmed.get(url);
    if (prefetched) warmed.delete(url);
    const page = await (prefetched ?? load(url,deadline));
    deadline.throwIfAborted();
    return page;
  };

  return {
    reader,
    warm(urls: Iterable<string>) {
      for (const url of urls) {
        if (background >= 2 || signal.aborted) break;
        if (!url || verified.has(url) || active.has(url) || warmed.has(url)) continue;
        background++;
        const pending = load(url,signal);
        warmed.set(url,pending);
        // Keep the error for the normal verifier and its retry policy.
        void pending.catch(() => {}).finally(() => { background--; });
      }
    },
  };
}
