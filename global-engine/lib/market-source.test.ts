import { test } from "node:test";
import assert from "node:assert/strict";
import { extractDirectoryPage } from "../../src/directory-discovery";
test("新发现的网页可按表格、折叠目录和分页提取，逐行保留来源", () => {
  const url = "https://directory.example.org/factories";
  const html =
    '<table><tr><th>Operator</th><th>Site</th></tr><tr><td>Alpha Ltd</td><td>North</td></tr></table><details><summary>Cooperative B</summary><p>Port Mill</p><p>Hill Mill</p></details><button aria-controls="mill">Company C</button><div id="mill">A facility<br>B facility</div><a rel="next" href="?p=2">next</a>';
  const { rows, next } = extractDirectoryPage(
    { kind: "html", url, html },
    url,
    true,
  );
  assert.deepEqual(
    rows.map((x) => x.quote).sort(),
    [
      "Alpha Ltd | North",
      "Cooperative B | Port Mill",
      "Cooperative B | Hill Mill",
      "Company C | A facility",
      "Company C | B facility",
    ].sort(),
  );
  assert.ok(rows.every((r) => r.sourceUrl === url));
  assert.deepEqual(next, [url + "?p=2"]);
});

test("行业代码表和行政区划用于定位范围，企业名录才逐行提取", async () => {
  const { listingSources } = await import("../market-tables");
  const sources = (
    ["classification", "register", "geography", "census"] as const
  ).map((kind) => ({
    kind,
    title: kind,
    url: "https://public.example/" + kind,
  }));
  assert.deepEqual(
    listingSources(sources).map((s) => s.kind),
    ["register", "census"],
  );
});
