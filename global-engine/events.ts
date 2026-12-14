export type SearchEvent = {
  query: string;
  count: number;
  http?: number;
  error?: string;
};
let report: ((value: SearchEvent) => void) | undefined;
let failures = 0;
export function watchSearch(callback: (value: SearchEvent) => void) {
  report = callback;
}
export function recordSearch(value: SearchEvent) {
  if (value.error) failures++;
  report?.(value);
}
export const failedSearches = () => failures;
type EntityEvent = { source: string; title: string; url: string; entities: string[]; reason: string };
let onEntity: ((value: EntityEvent) => void) | undefined;
export function watchEntities(callback: (value: EntityEvent) => void) {
  onEntity = callback;
}
export function recordEntity(value: EntityEvent) {
  if (!onEntity || !URL.canParse(value.url)) return;
  const url = new URL(value.url);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
  for (const key of [...url.searchParams.keys()])
    if (/token|key|auth|secret/i.test(key)) url.searchParams.delete(key);
  onEntity({...value,title:value.title.slice(0,500),url:url.href});
}
type ReadEvent = {
  url: string;
  state: string;
  status?: number;
  bytes?: number;
};
let onRead: ((value: ReadEvent) => void) | undefined;
export function watchReads(callback: (value: ReadEvent) => void) {
  onRead = callback;
}
export function recordRead(
  raw: string,
  state: string,
  status?: number,
  bytes?: number,
) {
  if (!onRead) return;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  for (const key of [...url.searchParams.keys()])
    if (/token|key|auth|secret/i.test(key)) url.searchParams.delete(key);
  onRead({ url: url.toString(), state, status, bytes });
}
