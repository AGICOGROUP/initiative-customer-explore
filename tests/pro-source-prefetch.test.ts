import assert from "node:assert/strict";
import { test } from "node:test";
import { createProPrefetch } from "../src/pro-source-prefetch";
import type { PublicPage } from "../src/historical-research/evidence";

test("Pro warms two distinct future sources, preserves the verifier retry, and stops scheduling on abort", async () => {
  const controller = new AbortController();
  const known = new Map<string,PublicPage>();
  const calls: string[] = [];
  const releases = new Map<string, { accept: () => void; reject: (error: Error) => void }>();
  const fixture = (url:string) => ({url,title:url,text:url,links:[]});
  known.set("seen",fixture("seen"));
  const prefetch = createProPrefetch(async url => {
    calls.push(url);
    return new Promise<PublicPage>((resolve,reject) => {
      releases.set(url,{accept:()=>resolve(fixture(url)),reject});
    });
  },controller.signal,known);
  const primary = prefetch.reader("a",controller.signal,true);
  prefetch.warm(["seen","a","b","b","c","d"]);
  await Promise.resolve();
  assert.deepEqual(calls,["a","b","c"]);
  assert.deepEqual([...known.keys()],["seen"]);
  const prefetched = prefetch.reader("b",controller.signal,true);
  releases.get("b")!.reject(Error("transient for verifier"));
  await assert.rejects(prefetched,/transient for verifier/u);
  const retry = prefetch.reader("b",controller.signal,true);
  await Promise.resolve();
  releases.get("b")!.accept();
  assert.equal((await retry).url,"b");
  releases.get("a")!.accept();
  assert.equal((await primary).url,"a");
  controller.abort();
  prefetch.warm(["d"]);
  await assert.rejects(prefetch.reader("c",controller.signal,true), {name:"AbortError"});
  releases.get("c")!.accept();
  assert.deepEqual(calls,["a","b","c","b"]);
});
