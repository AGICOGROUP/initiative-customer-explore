import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { load } from "cheerio";
import { createHash, randomUUID } from "node:crypto";
import type { Store } from "./store";
import type { Dossier } from "./domain";
import { readPdfText } from "./pdf-source";
import http from "node:http";
import https from "node:https";
async function pinnedGet(
  url: URL,
  address: { address: string; family: number },
  signal: AbortSignal,
): Promise<{ status: number; location?: string; type: string; data: Buffer }> {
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
        const type = String(response.headers["content-type"] || "");
        const limit =
          /application\/pdf/i.test(type) || /\.pdf$/i.test(url.pathname)
            ? 12_000_000
            : 2_000_000;
        let size = 0;
        const parts: Buffer[] = [];
        response.on("data", (part) => {
          size += part.length;
          if (size > limit) request.destroy(Error("来源文件超过大小限制"));
          else parts.push(part);
        });
        response.on("error", reject);
        response.on("end", () =>
          resolve({
            status: response.statusCode || 0,
            location: response.headers.location,
            type,
            data: Buffer.concat(parts),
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
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  for (let i = 0; i < 4; i++) {
    deadline.throwIfAborted();
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw Error("禁止的 URL");
    const hosts = await lookup(url.hostname, { all: true });
    if (!hosts.length || hosts.some((h) => !publicAddress(h.address)))
      throw Error("禁止访问私有地址");
    const response = await pinnedGet(url, hosts[0], deadline);
    if (response.status >= 300 && response.status < 400) {
      url = new URL(response.location || "", url);
      continue;
    }
    if (response.status < 200 || response.status >= 300)
      throw Error(`HTTP ${response.status}`);
    if (
      /application\/pdf/i.test(response.type) ||
      response.data.subarray(0, 5).toString() === "%PDF-"
    ) {
      return {
        url: url.href,
        title: decodeURIComponent(url.pathname.split("/").at(-1) || "PDF"),
        text: await readPdfText(response.data, url, deadline),
        links: [],
      };
    }
    if (!/text\/html|text\/plain|application\/xhtml\+xml/i.test(response.type))
      throw Error("当前读取器不支持此格式");
    const html = response.data.toString("utf8"),
      $ = load(html);
    $("script,style").remove();
    return {
      url: url.href,
      title: $("title").text(),
      text: $("body").text().replace(/\s+/g, " ").trim() || html,
      links: $("a[href]")
        .map((_, element) => $(element).attr("href") || "")
        .get(),
    };
  }
  throw Error("重定向过多");
}
const norm = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u00ad\u200b]+/g, "");
const digits = (value: string) => value.replace(/\D/g, "");
type PublicPage = Awaited<ReturnType<typeof readPublic>>;

function confirmsContact(page: PublicPage, channel: string) {
  const value = channel.trim();
  if (/^https?:\/\//i.test(value)) {
    const clean = (raw: string) => {
      try {
        const url = new URL(raw, page.url);
        return url.origin + url.pathname.replace(/\/$/, "") + url.search;
      } catch {
        return "";
      }
    };
    return [page.url, ...page.links].some(
      (link) => clean(link) === clean(value),
    );
  }
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
    return [page.text, ...page.links].some((part) =>
      part.toLowerCase().includes(value.toLowerCase()),
    );
  if (/^\+?[\d ().\-]+$/.test(value) && digits(value).length >= 7)
    return [page.text, ...page.links].some((part) =>
      (part.match(/\+?\d[\d ().\-]{5,}\d/g) || []).some(
        (number) => digits(number) === digits(value),
      ),
    );
  return false;
}

export function applyEvidence(
  d: Dossier,
  pages: ReadonlyMap<string, PublicPage>,
  assessmentQuotes: string[],
) {
  const gap = (
    category: Dossier["gaps"][number]["category"],
    detail: string,
    source: string,
  ) => {
    d.gaps.push({ category, status: "来源受限", detail, attempts: [source] });
    d.depth = "incomplete";
  };
  d.facts = d.facts.filter((fact) => {
    if (fact.kind === "inference") return true;
    const page = pages.get(fact.sourceUrl);
    const quote = norm(fact.quote);
    if (page && quote && norm(page.text).includes(quote)) return true;
    gap(fact.category, `摘录未通过正文核对：${fact.claim}`, fact.sourceUrl);
    return false;
  });
  d.contacts = d.contacts.filter((contact) => {
    const page = pages.get(contact.sourceUrl);
    if (
      page &&
      confirmsContact(page, contact.channel) &&
      (contact.kind !== "person" ||
        (norm(contact.name) && norm(page.text).includes(norm(contact.name))))
    )
      return true;
    gap(
      "联系渠道",
      `${contact.role || "公开"}联系渠道未通过正文核对`,
      contact.sourceUrl,
    );
    return false;
  });
  d.addresses = d.addresses.filter((address) => {
    const page = pages.get(address.sourceUrl);
    const value = norm(address.address);
    if (page && value && norm(page.text).includes(value)) return true;
    gap(
      "主体与地点",
      `地址未通过正文核对：${address.address}`,
      address.sourceUrl,
    );
    return false;
  });
  reconcileVerifiedSummary(d);
  const verified = d.facts.filter((fact) => fact.kind === "fact");
  const basis = new Map(
    verified
      .filter((fact) => hasEvidence(d, fact.category))
      .map((fact) => [
        norm(fact.quote),
        {
          category: fact.category,
          sourceUrl: fact.sourceUrl,
          quote: fact.quote,
        },
      ]),
  );
  if (
    d.match !== "matched" ||
    !assessmentQuotes.length ||
    !assessmentQuotes.every((quote) => basis.has(norm(quote)))
  ) {
    d.score = null;
    d.reasons = [];
  }
  d.assessmentEvidence =
    d.score === null
      ? []
      : [...new Set(assessmentQuotes.map(norm))].map((key) => basis.get(key)!);
  d.grade =
    d.score === null
      ? "待评估"
      : d.score >= 7
        ? "优先开发"
        : d.score >= 4
          ? "常规开发"
          : "观察";
  return d;
}

type Category = Dossier["facts"][number]["category"];

function hasEvidence(d: Dossier, category: Category) {
  return (
    d.facts.some(
      (fact) => fact.kind === "fact" && fact.category === category,
    ) &&
    !d.gaps.some(
      (item) =>
        item.category === category &&
        (item.status === "信息冲突" ||
          (category === "主体与地点" && item.status === "待更新")),
    )
  );
}

export function reconcileVerifiedSummary(d: Dossier) {
  const verified = d.facts.filter((fact) => fact.kind === "fact");
  const verifiedSummary = (category: Dossier["facts"][number]["category"]) =>
    [
      ...new Set(
        verified
          .filter((fact) => fact.category === category)
          .map((fact) => fact.claim),
      ),
    ]
      .slice(0, 4)
      .join("；");
  const hasFailedSource = (category: Dossier["facts"][number]["category"]) =>
    d.gaps.some(
      (item) => item.category === category && item.status === "来源受限",
    );
  if (!hasEvidence(d, "主体与地点") || !hasEvidence(d, "业务与设备场景")) {
    d.match = "pending";
    d.depth = "incomplete";
  }
  if (hasFailedSource("主体与地点") || !hasEvidence(d, "主体与地点")) {
    d.identityEvidence =
      verifiedSummary("主体与地点") || "当前主体与经营地点待核实";
  }
  if (hasFailedSource("业务与设备场景") || !hasEvidence(d, "业务与设备场景")) {
    d.business = verifiedSummary("业务与设备场景") || "相关业务待核实";
  }
  if (
    hasFailedSource("主体与地点") ||
    hasFailedSource("业务与设备场景") ||
    d.match === "pending"
  ) {
    d.fit =
      d.match === "matched"
        ? "已核实的当地业务符合本次画像，具体设备需求待核实"
        : "客户适配待进一步核实";
  }
  if (!hasEvidence(d, "相关业务活跃")) {
    d.activity = "相关业务活跃情况待核实";
    d.lastActivityDate = "";
  } else if (hasFailedSource("相关业务活跃")) {
    d.activity = verifiedSummary("相关业务活跃");
    if (
      !verified.some(
        (fact) =>
          fact.category === "相关业务活跃" &&
          fact.eventDate === d.lastActivityDate,
      )
    )
      d.lastActivityDate = "";
  }
  if (!hasEvidence(d, "体量与设施")) d.size = "体量与设施待核实";
  else if (hasFailedSource("体量与设施"))
    d.size = verifiedSummary("体量与设施");
  if (!hasEvidence(d, "项目与采购角色")) {
    d.procurementRole = "采购角色待核实";
    d.opportunity = "公开采购需求尚未证实";
  } else if (hasFailedSource("项目与采购角色")) {
    d.procurementRole = verifiedSummary("项目与采购角色");
    d.opportunity = "已核实的项目和采购角色见证据。其他采购信息待核实";
  }
  if (d.match !== "matched") {
    d.score = null;
    d.grade = "待评估";
    d.reasons = [];
    d.assessmentEvidence = [];
  }
  return d;
}

export async function verifyEvidence(
  store: Store,
  id: string,
  d: Dossier,
  signal: AbortSignal,
  assessmentQuotes: string[],
) {
  const urls = [
    ...new Set(
      [
        ...d.facts
          .filter((fact) => fact.kind === "fact")
          .map((f) => f.sourceUrl),
        ...d.contacts.map((c) => c.sourceUrl),
        ...d.addresses.map((a) => a.sourceUrl),
      ].filter(Boolean),
    ),
  ];
  const pages = new Map<string, PublicPage>();
  const limitedUrls = urls.slice(0, 15);
  for (let start = 0; start < limitedUrls.length; start += 4) {
    signal.throwIfAborted();
    const batch = limitedUrls.slice(start, start + 4);
    const results = await Promise.allSettled(
      batch.map((url) => readPublic(url, signal)),
    );
    signal.throwIfAborted();
    for (const [index, result] of results.entries()) {
      const url = batch[index];
      if (result.status === "rejected") {
        await store.event(id, "source_error", `读取失败：${url}`, {
          error: String(result.reason),
        });
        continue;
      }
      const page = result.value;
      pages.set(url, page);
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
    }
  }
  return applyEvidence(d, pages, assessmentQuotes);
}
