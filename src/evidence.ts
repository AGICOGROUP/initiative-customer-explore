import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { load } from "cheerio";
import { createHash, randomUUID } from "node:crypto";
import type { Store } from "./store";
import type { Dossier } from "./domain";
import http from "node:http";
import https from "node:https";
async function pinnedGet(
  url: URL,
  address: { address: string; family: number },
  signal: AbortSignal,
): Promise<{ status: number; location?: string; type: string; html: string }> {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).get(
      url,
      {
        signal,
        headers: {
          "User-Agent": "AGICO-Research/0.1",
          "Accept-Encoding": "identity",
        },
        lookup: ((_host: any, _options: any, cb: any) =>
          cb(null, [address])) as any,
      },
      (response) => {
        let size = 0;
        const parts: Buffer[] = [];
        response.on("data", (part) => {
          size += part.length;
          if (size > 2_000_000) request.destroy(Error("页面超过大小限制"));
          else parts.push(part);
        });
        response.on("error", reject);
        response.on("end", () =>
          resolve({
            status: response.statusCode || 0,
            location: response.headers.location,
            type: String(response.headers["content-type"] || ""),
            html: Buffer.concat(parts).toString("utf8"),
          }),
        );
      },
    );
    request.on("error", reject);
  });
}
export function publicAddress(ip: string) {
  if (isIP(ip) === 6)
    return (
      !/^(::|fc|fd|fe80|ff)/i.test(ip) &&
      !ip.toLowerCase().startsWith("::ffff:")
    );
  const a = ip.split(".").map(Number);
  return (
    a.length === 4 &&
    a[0] !== 0 &&
    a[0] !== 10 &&
    a[0] !== 127 &&
    a[0] !== 169 &&
    a[0] !== 192 &&
    !(a[0] === 172 && a[1] >= 16 && a[1] <= 31) &&
    a[0] < 224 &&
    !(a[0] === 100 && a[1] >= 64 && a[1] <= 127)
  );
}
export async function readPublic(raw: string, signal: AbortSignal) {
  let url = new URL(raw);
  for (let i = 0; i < 4; i++) {
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw Error("禁止的 URL");
    const hosts = await lookup(url.hostname, { all: true });
    if (!hosts.length || hosts.some((h) => !publicAddress(h.address)))
      throw Error("禁止访问私有地址");
    const response = await pinnedGet(
      url,
      hosts[0],
      AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    );
    if (response.status >= 300 && response.status < 400) {
      url = new URL(response.location || "", url);
      continue;
    }
    if (response.status < 200 || response.status >= 300)
      throw Error(`HTTP ${response.status}`);
    if (!/text\/html|text\/plain/i.test(response.type))
      throw Error("当前读取器不支持此格式");
    const html = response.html,
      $ = load(html);
    $("script,style").remove();
    return {
      url: url.href,
      title: $("title").text(),
      text: $("body").text().replace(/\s+/g, " ").trim() || html,
    };
  }
  throw Error("重定向过多");
}
export async function verifyEvidence(
  store: Store,
  id: string,
  d: Dossier,
  signal: AbortSignal,
) {
  const urls = [
    ...new Set(
      [
        ...d.facts.map((f) => f.sourceUrl),
        ...d.contacts.map((c) => c.sourceUrl),
        ...d.addresses.map((a) => a.sourceUrl),
      ].filter(Boolean),
    ),
  ];
  const pages = new Map<string, string>();
  for (const url of urls.slice(0, 15)) {
    try {
      const page = await readPublic(url, signal);
      pages.set(url, page.text);
      await store.db.query(
        "INSERT INTO sources(id,run_id,url,title,excerpt,hash,status) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          randomUUID(),
          id,
          url,
          page.title,
          page.text.slice(0, 50000),
          createHash("sha256").update(page.text).digest("hex"),
          "read",
        ],
      );
    } catch (e) {
      await store.event(id, "source_error", `读取失败：${url}`, {
        error: String(e),
      });
    }
  }
  const norm = (s: string) =>
    s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  for (const fact of d.facts) {
    if (
      fact.kind === "fact" &&
      (!pages.has(fact.sourceUrl) ||
        !norm(pages.get(fact.sourceUrl)!).includes(norm(fact.quote)))
    ) {
      fact.kind = "inference";
      d.gaps.push({
        category: fact.category,
        status: "来源受限",
        detail: "摘录未能通过独立正文核对，此主张待核实",
        attempts: [fact.sourceUrl],
      });
      d.depth = "incomplete";
    }
  }
  d.contacts = d.contacts.filter((c) => {
    const page = pages.get(c.sourceUrl);
    if (page && norm(page).includes(norm(c.channel))) return true;
    d.gaps.push({
      category: "联系渠道",
      status: "来源受限",
      detail: `${c.role} 联系渠道未通过正文核对，未作为可用渠道展示`,
      attempts: [c.sourceUrl],
    });
    d.depth = "incomplete";
    return false;
  });
  for (const category of ["主体与地点", "业务与设备场景"])
    if (!d.facts.some((f) => f.kind === "fact" && f.category === category)) {
      d.match = "pending";
      d.score = null;
      d.grade = "待评估";
      d.depth = "incomplete";
    }
  if (d.gaps.some((g) => g.status === "来源受限" || g.status === "信息冲突")) {
    d.score = null;
    d.grade = "待评估";
    d.activity = "待核实：请查看事实与缺口中的证据状态";
    d.size = "待核实：请查看事实与缺口中的证据状态";
  }
  return d;
}
