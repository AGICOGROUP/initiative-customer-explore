import { sourceRecordSupports } from "./disclosures";
import { lookup } from "node:dns/promises";
import { isIP, type TcpNetConnectOpts } from "node:net";
import { load } from "cheerio";
import { createHash, randomUUID } from "node:crypto";
import type { Store } from "./store";
import type { Dossier } from "./domain";
import { completeAuthorityDocument, isSameProjectEvidence, verifyProjectSignals } from "./procurement";
import { readPdfDirectoryPage, readPdfText } from "./pdf-source";
import { protectResearchText, protectResearchValue } from "./research-privacy";
import {
  hasWebsiteEvidence,
  reconcileWebsite,
  websiteLegalLinks,
} from "./website-evidence";
import http from "node:http";
import https from "node:https";
import { setTimeout as sleep } from "node:timers/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  historicalPersonRole,
  contactNeedsVerification,
  genericMailbox,
  legacyPerson,
} from "./dossier-presentation";

const cleanSourceText = (text: string) =>
  text.replaceAll("\0", "").toWellFormed();

export type PublicPage = {
  organizations?: { name: string; url: string }[];
  url: string;
  title: string;
  text: string;
  links: string[];
  footerText?: string;
  contactText?: string;
  contactRecords?: string[];
  staffBlocks?: { name: string; role: string; quote: string; scope: string; channels: string[] }[];
  personCards?: {
    name: string;
    role: string;
    company: string;
    channels: string[];
  }[];
  readVia?: "configured-proxy";
};
async function pinnedGet(
  url: URL,
  addresses: { address: string; family: number }[],
  signal: AbortSignal,
  pdfLimit = 12_000_000,
): Promise<{ status: number; location?: string; type: string; data: Buffer }> {
  return new Promise((resolve, reject) => {
    const options = {
      signal,
      headers: {
        "User-Agent": "AGICO-Research/0.1",
        "Accept-Encoding": "identity",
      },
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 500,
      lookup: ((_host: any, options: any, cb: any) => {
        if (options.all) cb(null, addresses);
        else cb(null, addresses[0].address, addresses[0].family);
      }) as any,
    } satisfies http.RequestOptions &
      Pick<
        TcpNetConnectOpts,
        "autoSelectFamily" | "autoSelectFamilyAttemptTimeout"
      >;
    const request = (url.protocol === "https:" ? https : http).get(
      url,
      options,
      (response) => {
        const type = String(response.headers["content-type"] || "");
        const limit =
          /application\/pdf/i.test(type) || /\.pdf$/i.test(url.pathname)
            ? pdfLimit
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
    request.on("error", (error) =>
      reject(signal.aborted ? signal.reason : error),
    );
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
async function downloadPublic(url: URL, deadline: AbortSignal, pdfLimit?: number) {
  for (let i = 0; i < 4; i++) {
    deadline.throwIfAborted();
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw Error("禁止的 URL");
    const hosts = await lookup(url.hostname, { all: true });
    deadline.throwIfAborted();
    if (!hosts.length || hosts.some((h) => !publicAddress(h.address)))
      throw Error("禁止访问私有地址");
    const response = await pinnedGet(url, hosts, deadline, pdfLimit);
    if (response.status >= 300 && response.status < 400) {
      url = new URL(response.location || "", url);
      continue;
    }
    if (response.status < 200 || response.status >= 300)
      throw Error(`HTTP ${response.status}`);
    return { url, type: response.type, data: response.data };
  }
  throw Error("重定向过多");
}

export async function readPublicSearch(query: string, signal: AbortSignal) {
  const url = new URL("https://www.bing.com/search");
  url.search = new URLSearchParams({ q: query, format: "rss" }).toString();
  const got = await downloadPublic(url, AbortSignal.any([signal, AbortSignal.timeout(18000)]));
  if (!["www.bing.com", "cn.bing.com"].includes(got.url.hostname) || got.url.pathname !== "/search")
    throw Error("公开搜索入口不可用");
  const $ = load(got.data, { xmlMode: true });
  return $("rss channel item").slice(0, 8).map((_, node) => ({
    title: $(node).children("title").text(),
    url: $(node).children("link").text(),
    excerpt: $(node).children("description").text(),
  })).get();
}

type PublicDownload = Awaited<ReturnType<typeof downloadPublic>> & {
  readVia?: PublicPage["readVia"];
};

async function downloadWithFallback(
  url: URL,
  signal: AbortSignal,
): Promise<PublicDownload> {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  const hosts = (process.env.RESEARCH_PUBLIC_PROXY_HOSTS || "")
    .toLowerCase()
    .split(",")
    .map((host) => host.trim());
  const eligible =
    proxy &&
    hosts.includes(url.hostname.toLowerCase()) &&
    url.protocol === "https:" &&
    !url.port &&
    !url.username &&
    !url.password &&
    /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) &&
    !isIP(url.hostname);
  if (!eligible) return downloadPublic(url, signal);
  const directTimeout = new AbortController();
  const direct = AbortSignal.any([signal, directTimeout.signal]);
  const timer = setTimeout(() => directTimeout.abort(Error("ETIMEDOUT")), 3500);
  timer.unref();
  try {
    return await Promise.race([
      downloadPublic(url, direct),
      sleep(4000, undefined, { signal: direct, ref: false }),
    ]).then((response) => {
      if (!response) throw Error("ETIMEDOUT");
      return response;
    });
  } catch (error) {
    signal.throwIfAborted();
    // Only operator-approved public HTTPS hosts. The proxy resolves the host,
    // so no credentials, custom ports, or redirects are accepted here.
    if (
      !directTimeout.signal.aborted &&
      !/\b(?:ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH)\b/i.test(
        String(error),
      )
    )
      throw error;
    const { stdout } = await promisify(execFile)(
      process.platform === "win32" ? "curl.exe" : "curl",
      [
        "-q",
        "--silent",
        "--show-error",
        "--fail",
        "--proto",
        "=https",
        "--proxy",
        proxy,
        "--noproxy",
        "none.invalid",
        "--max-time",
        "12",
        "--max-filesize",
        "12000000",
        "--write-out",
        "\n%{http_code} %{content_type}",
        "--url",
        url.href,
      ],
      { signal, encoding: "buffer", maxBuffer: 12_010_000, windowsHide: true },
    ).catch(() => {
      throw Error("配置的公开网页备用读取失败");
    });
    const boundary = stdout.lastIndexOf(10);
    const header = /^200 (.+)$/.exec(stdout.subarray(boundary + 1).toString());
    if (!header || boundary < 0) throw Error("备用读取未取得原始正文");
    return {
      url,
      type: header[1],
      data: stdout.subarray(0, boundary),
      readVia: "configured-proxy",
    };
  } finally {
    clearTimeout(timer);
    directTimeout.abort();
  }
}

async function readDownloadedPage(
  { url, type, data }: PublicDownload,
  deadline: AbortSignal,
  namedChannels: boolean,
): Promise<PublicPage> {
  deadline.throwIfAborted();
  if (
    /application\/pdf/i.test(type) ||
    data.subarray(0, 5).toString() === "%PDF-"
  ) {
    return {
      url: url.href,
      title: decodeURIComponent(url.pathname.split("/").at(-1) || "PDF"),
      text: protectResearchText(await readPdfText(data, url, deadline)),
      links: [],
    };
  }
  if (!/text\/html|text\/plain|application\/xhtml\+xml/i.test(type))
    throw Error("当前读取器不支持此格式");
  const headerCharset = /\bcharset\s*=\s*["']?([a-z0-9_-]+)/i.exec(type)?.[1];
  const metaCharset = /<meta\b[^>]*\bcharset\s*=\s*["']?([a-z0-9_-]+)/i
    .exec(data.subarray(0, 4096).toString("latin1"))?.[1];
  let html = data.toString("utf8");
  const encoding = headerCharset || metaCharset;
  if (encoding && !/^utf-?8$/i.test(encoding)) {
    try { html = new TextDecoder(encoding).decode(data); } catch { /* Preserve the normal UTF-8 fallback. */ }
  }
  if (/text\/plain/i.test(type))
    return { url: url.href, title: "", text: protectResearchText(html), links: [] };
  const page = parsePublicHtml(url.href, html, namedChannels);
  if (!page.text.trim() && !page.organizations?.length)
    throw Error("网页响应没有可核对的正文");
  return protectResearchValue(page);
}

export async function readPublic(
  raw: string,
  signal: AbortSignal,
  namedChannels = true,
): Promise<PublicPage> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  const download = await downloadWithFallback(new URL(raw), deadline);
  const page = await readDownloadedPage(download, deadline, namedChannels);
  return { ...page, readVia: download.readVia };
}

export async function readPublicGovernancePdf(raw: string, signal: AbortSignal): Promise<PublicPage> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(28_000)]);
  const document = await downloadPublic(new URL(raw), deadline, 20_000_000);
  if (document.data.subarray(0,5).toString() !== "%PDF-") throw Error("来源未返回 PDF 原件");
  return readDownloadedPage(document, deadline, false);
}

export async function readSmallPublicHtml(raw: string, signal: AbortSignal) {
  const requested = new URL(raw);
  const page = await downloadPublic(requested, signal);
  if (page.url.origin !== requested.origin || !/(?:text\/html|application\/xhtml\+xml)/i.test(page.type) ||
      page.data.length > 512 * 1024) throw Error("名录未返回预期的公开 HTML");
  return page.data.toString("utf8");
}

export function createPublicDirectoryReader() {
  const pdfFiles = new Map<string, Awaited<ReturnType<typeof downloadPublic>>>();
  return async (raw: string, signal: AbortSignal) => {
    const destination = new URL(raw);
    if (/\.(?:example|test|invalid|localhost)$/iu.test(destination.hostname))
      throw Error("保留域名没有公开原文");
    const fragment = /^#page=(\d+)$/u.exec(destination.hash);
    destination.hash = "";
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    // The listing path uses the existing public-only direct download. A blocked
    // response does not go through the configured alternate reader.
    const document = pdfFiles.get(destination.href) ?? await downloadPublic(destination, deadline);
    if (/application\/pdf/i.test(document.type) || document.data.subarray(0, 5).toString() === "%PDF-") {
      if (!pdfFiles.has(destination.href)) {
        if (pdfFiles.size >= 4) pdfFiles.delete(pdfFiles.keys().next().value!);
        pdfFiles.set(destination.href, document);
      }
      const page = Number(fragment?.[1] ?? 1);
      const result = await readPdfDirectoryPage(document.data, page, deadline);
      const url = new URL(document.url.href);
      url.hash = `page=${page}`;
      const next = new URL(url.href);
      next.hash = `page=${page + 1}`;
      return { kind: "table" as const, url: url.href, rows: result.rows,
        next: page < result.totalPages ? [next.href] : [], totalPages: result.totalPages };
    }
    if (!/(?:text\/html|application\/xhtml\+xml)/i.test(document.type))
      throw Error("无可解析的公开名录表");
    const charset = /\bcharset\s*=\s*["']?([a-z0-9_-]+)/i.exec(document.type)?.[1];
    let html = document.data.toString("utf8");
    if (charset) {
      try { html = new TextDecoder(charset).decode(document.data); } catch { /* UTF-8 fallback. */ }
    }
    return { kind: "html" as const, url: document.url.href, html };
  };
}

const transientReadError =
  /\bHTTP (?:408|425|429|500|502|503|504)\b|\b(?:ETIMEDOUT|ECONNRESET|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ECONNREFUSED)\b|TimeoutError|socket hang up/i;
const permanentReadError =
  /\bHTTP (?:401|403|404|410|451)\b|unable to verify the first certificate|certificate has expired/i;
class CachedSourceError extends Error {
  constructor(cause: unknown) {
    super(String(cause), { cause });
    this.name = "CachedSourceError";
  }
}

export function createPublicReader(
  runSignal: AbortSignal,
  download: (
    url: URL,
    signal: AbortSignal,
  ) => Promise<PublicDownload> = downloadWithFallback,
  cooldownMs = 10_000,
): typeof readPublic {
  const inFlight = new Map<string, Promise<PublicDownload>>();
  const cached = new Map<string, PublicDownload>();
  const failures = new Map<string, { error: unknown; count: number; retryAt: number }>();
  const hostRequests = new Map<string, Set<Promise<PublicDownload>>>();
  const parsed = new Map<string, Promise<PublicPage>>();
  const maxBytes = 48 * 1024 * 1024;
  let bytes = 0;
  const readHost = async (url: URL) => {
    const host = url.hostname.replace(/^www\./, "");
    let active = hostRequests.get(host);
    if (!active) hostRequests.set(host, active = new Set());
    while (active.size >= 2) {
      await Promise.race([...active].map(task => task.catch(() => undefined)));
      runSignal.throwIfAborted();
    }
    runSignal.throwIfAborted();
    const task = Promise.resolve().then(() =>
      download(url, AbortSignal.any([runSignal, AbortSignal.timeout(20000)])));
    active.add(task);
    try {
      return await task;
    } finally {
      active.delete(task);
    }
  };
  return async (raw, signal, namedChannels = true) => {
    const deadline = AbortSignal.any([
      runSignal,
      signal,
      AbortSignal.timeout(20000),
    ]);
    deadline.throwIfAborted();
    const url = new URL(raw);
    const fragment = url.hash;
    url.hash = "";
    const key = url.href;
    const failed = failures.get(key);
    if (failed && Date.now() < failed.retryAt) throw new CachedSourceError(failed.error);
    let response = cached.get(key);
    if (response) {
      cached.delete(key);
      cached.set(key, response);
    } else {
      let pending = inFlight.get(key);
      if (!pending) {
        pending = readHost(url)
          .then((file) => {
            failures.delete(key);
            while (bytes + file.data.length > maxBytes || cached.size >= 256) {
              const oldest = cached.keys().next().value;
              if (oldest === undefined) return file;
              bytes -= cached.get(oldest)!.data.length;
              cached.delete(oldest);
            }
            cached.set(key, file);
            bytes += file.data.length;
            return file;
          })
          .catch((error) => {
            if (!runSignal.aborted) {
              const message = String(error);
              const permanent = permanentReadError.test(message);
              const count = failed && !failed.retryAt ? failed.count + 1 : 1;
              if (permanent || transientReadError.test(message)) {
                failures.delete(key);
                failures.set(key, { error, count, retryAt: permanent ? Infinity : count >= 2 ? Date.now() + cooldownMs : 0 });
                if (failures.size > 256) failures.delete(failures.keys().next().value!);
              }
            }
            throw error;
          })
          .finally(() => inFlight.delete(key));
        inFlight.set(key, pending);
      }
      response = await pending;
    }
    const destination = new URL(response.url);
    if (!destination.hash && /^#page=\d+$/i.test(fragment)) destination.hash = fragment;
    const parsedKey = JSON.stringify([destination.href, namedChannels]);
    let page = parsed.get(parsedKey);
    if (!page) {
      const file = response;
      page = readDownloadedPage(
        { ...file, url: destination },
        AbortSignal.any([runSignal, AbortSignal.timeout(20000)]),
        namedChannels,
      ).then((content) => ({ ...content, readVia: file.readVia }))
        .catch((error) => {
          if (parsed.get(parsedKey) === page) parsed.delete(parsedKey);
          throw error;
        });
      parsed.set(parsedKey, page);
      if (parsed.size > 120) parsed.delete(parsed.keys().next().value!);
    } else {
      parsed.delete(parsedKey);
      parsed.set(parsedKey, page);
    }
    const result = await page;
    deadline.throwIfAborted();
    return result;
  };
}
export function parsePublicHtml(
  url: string,
  html: string,
  namedChannels = true,
): PublicPage {
  const $ = load(html);
  const organizations: NonNullable<PublicPage["organizations"]> = [];
  for (const item of $('script[type="application/ld+json"]').slice(0, 20)) {
    try {
      const raw = $(item).text();
      if (raw.length > 100_000) continue;
      const data = JSON.parse(raw);
      const items = Array.isArray(data) ? data : Array.isArray(data?.["@graph"]) ? data["@graph"] : [data];
      for (const item of items) {
        const type = Array.isArray(item?.["@type"]) ? item["@type"] : [item?.["@type"]];
        const name = item?.legalName || item?.name;
        if (type.some((value: string) => ["Organization","Corporation","LocalBusiness"].includes(value)) &&
            typeof name === "string" && typeof item?.url === "string" && /^https?:\/\//i.test(item.url))
          organizations.push({ name, url: item.url });
      }
    } catch { /* Ignore invalid website metadata. */ }
  }
  $("script,style,template,[hidden]").remove();
  // Keep HTML indentation from splitting names and phones in the same DOM row.
  if (namedChannels)
    $("body,body *")
      .contents()
      .filter((_, el) => el.type === "text")
      .each((_, el) => {
        if (el.type === "text") el.data = el.data.replace(/\s+/g, " ");
      });
  $("br").replaceWith("\n");
  const blocks = $(
    "p,div,li,tr,article,section,header,footer,address,h1,h2,h3,h4",
  );
  blocks.prepend(" ").append(" ");
  $("td,th").append(" ");
  const text = $("body").text().replace(/\s+/g, " ").trim();
  const anchors = $("a[href]");
  const page: PublicPage = {
    url,
    text,
    title: $("title").text(),
    footerText: $("footer").text().replace(/\s+/g, " ").trim(),
    organizations,
    links: anchors.map((_, element) => $(element).attr("href") || "").get(),
  };
  if (!namedChannels) return page;
  const staffRole = /\b(?:director|directeur|directrice|manager|head|responsable|leiter|gerente|diretor|president|président|ceo|coo|cfo)\b/iu;
  const nameShape = /^\p{L}[\p{L}\p{M}'’.-]+(?:\s+\p{L}[\p{L}\p{M}'’.-]+){1,4}$/u;
  const flat = (value: string) => value.replace(/\s+/gu, " ").trim();
  page.staffBlocks = $("h2,h3,h4,strong,[itemprop='name']").map((_, element) => {
    const label = $(element);
    const name = flat(label.text());
    if (!nameShape.test(name)) return null;
    const block = label.parent();
    if (block.find("h2,h3,h4,strong,[itemprop='name']").length !== 1) return null;
    const original = flat(block.text());
    const tail = original.slice(name.length).trim();
    const role = flat((tail.match(/^\(([^()]{3,125})\)/u)?.[1] ??
      label.next().filter("p,span,div,[itemprop='jobTitle']").text()).trim());
    if (!role || role.length > 125 || !staffRole.test(role)) return null;
    const adjacent = block.is("address") ? block.next("address") : block.slice(0,0);
    const bundle = adjacent.find("h2,h3,h4,strong,[itemprop='name']").length ? [block] : [block, adjacent];
    const channels = bundle.flatMap(part => part.find('a[href^="mailto:"],a[href^="tel:"]').map((_, anchor) => {
      const href = ($(anchor).attr("href") ?? "").replace(/^(mailto|tel):/iu,"").split("?")[0];
      const visible = flat($(anchor).text());
      return href.includes("@") ? href : href.replace(/\D/gu,"") === visible.replace(/\D/gu,"") ? visible : "";
    }).get()).filter(Boolean);
    const quote = bundle.map(part => flat(part.text())).filter(Boolean).join(" ");
    const container = block.parents().not("html,body").slice(0,4).last();
    const scope = flat(block.is("address") ? container.prev().text() + " " + container.text() :
      block.parent("section,article,li,tr").text() || block.text()).slice(0,1600);
    return {name, role, quote, scope, channels:[...new Set(channels)]};
  }).get().slice(0,80);
  page.personCards = $(' [role="dialog"][aria-label]')
    .map((_, element) => {
      const card = $(element);
      const name = card.attr("aria-label")?.trim() || "";
      const heading = card.find("h1,h2,h3,h4").first();
      const label = heading
        .prev()
        .text()
        .trim()
        .split(/\s+·\s+/u);
      if (!name || fold(heading.text()) !== fold(name) || label.length !== 2)
        return null;
      const channels = card
        .find('a[href^="tel:"],a[href^="mailto:"]')
        .map(
          (_, a) =>
            ($(a).attr("href") || "")
              .replace(/^(tel|mailto):/i, "")
              .split("?")[0],
        )
        .get();
      return { name, role: label[0], company: label[1], channels };
    })
    .get();
  // A labeled contact in a single HTML paragraph can put each channel after a line break.
  page.contactRecords = $("p, ul, ol")
    .map((_, element) => {
      const block = $(element);
      return (
        block.is("p")
          ? block.text()
          : block
              .children("li")
              .map((_, item) => $(item).text().trim())
              .get()
              .join("\n")
      ).trim();
    })
    .get()
    .filter((record) => /^(?:yetkili kişi|tesis sorumlusu)\s*:/iu.test(record));
  // Keep the destination beside its anchor for matching a person's own row.
  anchors.each((_, el) => {
    const href = $(el).attr("href") || "";
    if (/^(mailto:|tel:|https?:|\/)/i.test(href))
      $(el).append($("<span>").text(" " + href + " "));
  });
  const records = "tr,li,[itemtype$='/Person'],.team-member";
  blocks
    .filter((_, el) => $(el).is(records) || !$(el).parents(records).length)
    .prepend("\n")
    .append("\n");
  page.contactText = $("body").text();
  return page;
}
const norm = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u00ad\u200b]+/g, "");
const digits = (value: string) => value.replace(/\D/g, "");
const entityName = (name: string) =>
  fold(name)
    .replace(/[.,]/g, "")
    .replace(/\s+sa de cv$/, "")
    .trim();
function sameCardChannel(a: string, b: string, country: string) {
  if (a.includes("@") || b.includes("@")) return fold(a) === fold(b);
  if (!/^\+?[\d ().–-]{7,24}$/.test(a) || !/^\+?[\d ().–-]{7,24}$/.test(b))
    return false;
  const canonical = (value: string) =>
    /mexico|墨西哥/i.test(fold(country))
      ? digits(value).replace(/^521?(?=\d{10}$)/, "")
      : /brasil|brazil|巴西/i.test(country)
        ? digits(value).replace(/^55(?=\d{10,11}$)/, "")
        : digits(value);
  return canonical(a) === canonical(b);
}
const genericPerson =
  /^(?:未核实|未公开|未知|部门|管理团队|负责人|总经理|unknown|unverified|management|team|company|contact|diretor[a]?|gerente|contato|comercial|departamento|equipe)$/i;
const formerRole =
  /\b(?:former|previous|ancien(?:ne)?|antig[oa]|ex)[ -]|前任|曾任|已离职/;
const fold = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\u00ad\u200b]/g, "")
    .replace(/\s+/g, " ")
    .trim();
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Compare a complete Brazilian street address on a confirmed company site.
// A site contact address does not on its own establish a registered office or plant.
function brazilContactAddress(value: string, page: PublicPage) {
  const normalized = (text: string) => fold(text)
    .replace(/\b(?:cep|n[º°o]\.?)(?=\s*\d)/gu, "")
    .replace(/\b(?:r\.|r\b|rua\b)\s*/gu, "rua ")
    .replace(/\b(?:av\.|av\b|avenida\b)\s*/gu, "avenida ")
    .replace(/\b(\d{5})\s*[-–—]?\s*(\d{3})\b/gu, "$1$2")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const input = normalized(value);
  const zipFirst = /^(rua|avenida) (.+?) (\d{1,5}) (\d{8}) ([a-z ]+) ([a-z]{2})$/u.exec(input);
  const zipLast = /^(rua|avenida) (.+?) (\d{1,5}) ([a-z ]+) ([a-z]{2}) (\d{8})$/u.exec(input);
  const parts = zipFirst ?? zipLast;
  if (!parts || !/[a-z]{3}/u.test(parts[2])) return false;
  const [, kind, street, door, a, b, c] = parts;
  const [zip, city, state] = zipFirst ? [a, b, c] : [c, a, b];
  if (!/^(?:ac|al|ap|am|ba|ce|df|es|go|ma|mt|ms|mg|pa|pb|pr|pe|pi|rj|rn|rs|ro|rr|sc|sp|se|to)$/u.test(state)) return false;
  const text = normalized(page.text);
  const prefix = `${kind} ${street} ${door}`;
  return containsPhrase(text, `${prefix} ${zip} ${city} ${state}`) ||
    containsPhrase(text, `${prefix} ${city} ${state} ${zip}`);
}

function officialContactAddress(d: Dossier, address: Dossier["addresses"][number], pages: ReadonlyMap<string, PublicPage>) {
  if (!/^(?:brasil|brazil|巴西)$/iu.test(d.country.trim()) || !d.website ||
      host(address.sourceUrl) !== host(d.website) || d.gaps.some(g =>
        g.category === "主体与地点" && g.status === "信息冲突")) return;
  return [pages.get(address.sourceUrl), pages.get(d.website)].find(page => page &&
    host(page.url) === host(d.website) && brazilContactAddress(address.address, page));
}

function containsPhrase(text: string, phrase: string) {
  const start = /^[\p{Script=Latin}\d]/u.test(phrase)
    ? "(?<![\\p{L}\\p{N}])"
    : "";
  const end = /[\p{Script=Latin}\d]$/u.test(phrase) ? "(?![\\p{L}\\p{N}])" : "";
  return !!phrase && new RegExp(start + escape(phrase) + end, "u").test(text);
}

function confirmsRole(text: string, name: string, role: string) {
  const link =
    "[\\s,():–—-]*(?:(?:is|as|the|our|e|o|a|como|de|da|do|est|le|la|es|el|cargo|role|title|担任|任|为)\\s*){0,4}[\\s,():–—-]*";
  const association = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${escape(name)}${link}${escape(role)}|${escape(role)}${link}${escape(name)})(?![\\p{L}\\p{N}])`,
    "u",
  );
  const match = association.exec(text);
  if (!role || !match) return false;
  const context = text.slice(
    Math.max(0, match.index - 24),
    match.index + match[0].length,
  );
  return !formerRole.test(context);
}

// Flattened PDF forms may put several personal fields on one line. Consume
// only known labels and complete values from this person's own named record.
function personalFormField(prefix: string, name: string, email: boolean) {
  const label = /(?:^|\b)nome\s*:\s*/gu;
  const start = [...prefix.matchAll(label)].at(-1);
  if (!start) return false;
  const record = prefix.slice(start.index! + start[0].length);
  const heading = new RegExp(
    `^${escape(name)}\\s+cargo\\s*:\\s*([^:;|]{1,70}?)\\s+(?=(?:celular|whatsapp|telefone|e-?mail)\\s*[:/])`,
    "u",
  ).exec(record);
  if (
    !heading ||
    /\b(?:empresa|corporativo|cnpj|razao social|dados|endereco|unidade|sede|departamento)\b/.test(
      heading[1],
    )
  )
    return false;
  const phoneLabel =
    "(?:celular(?:\\s*\\/\\s*whatsapp)?|whatsapp|telefone)\\s*:\\s*";
  const emailLabel = "e-?mail\\s*:\\s*";
  const complete = `(?:${phoneLabel}\\+?[\\d ().–-]{7,24}|${emailLabel}[^\\s:;|@]+@[^\\s:;|@]+)`;
  return new RegExp(
    `^(?:${complete}[\\s;|]+){0,3}${email ? emailLabel : phoneLabel}$`,
  ).test(record.slice(heading[0].length));
}

function confirmsContact(
  page: PublicPage,
  channel: string,
  country: string,
  person?: Dossier["contacts"][number],
) {
  const value = channel.trim();
  const name = person && fold(person.name);
  const role = person && fold(person.role);
  if (person && (!name || genericPerson.test(name))) return false;
  if (person && genericMailbox.test(value)) return false;
  const isAssociated = (raw: string, start: number, end: number) => {
    if (!name) return true;
    // A different name or prose between the name and channel breaks the association.
    const adjacent = (part: string, before: boolean) => {
      let gap = fold(part);
      const match = before ? gap.lastIndexOf(name) : gap.indexOf(name);
      if (
        match < 0 ||
        !containsPhrase(
          gap.slice(Math.max(0, match - 1), match + name.length + 1),
          name,
        )
      )
        return false;
      gap = before ? gap.slice(match + name.length) : gap.slice(0, match);
      if (role) gap = gap.replace(role, "");
      // Tender notices often use one line per person, with the email after "phone /".
      if (before && value.includes("@"))
        gap = gap.replace(/^[\s–—:-]*\+?\d[\d ().–-]{7,23}\s*\/\s*$/u, "");
      return !gap
        .replace(
          /\b(?:mailto|tel|telefone|phone|celular|mobile|direct|email|e-mail|contato|contact|whatsapp|linkedin)\b/g,
          "",
        )
        .replace(/[\s\p{P}]/gu, "");
    };
    const left = raw
      .slice(Math.max(0, start - 160), start)
      .split(/[;\n•]/)
      .at(-1)!;
    const right = raw.slice(end, end + 160).split(/[;\n•]/)[0];
    return (
      adjacent(left, true) ||
      (!left.trim() && adjacent(right, false)) ||
      (!/^https?:/i.test(value) &&
        personalFormField(
          fold(raw.slice(Math.max(0, start - 450), start)),
          name,
          value.includes("@"),
        ))
    );
  };
  if (
    person &&
    page.contactRecords?.some((record) => {
      const [heading, ...fields] = record.split("\n").map(fold);
      if (!name || !/^(?:yetkili kisi|tesis sorumlusu)\s*:\s*/u.test(heading))
        return false;
      if (
        heading.replace(/^(?:yetkili kisi|tesis sorumlusu)\s*:\s*/u, "") !==
        name
      )
        return false;
      const boundary = fields.findIndex((field) =>
        /^(?:yetkili kisi|tesis sorumlusu|adres)\s*:/u.test(field),
      );
      return (boundary < 0 ? fields : fields.slice(0, boundary)).some(
        (field) => {
          const email = /^e-?mail\s*:\s*([^\s@]+@[^\s@]+\.[^\s@]+)$/u.exec(
            field,
          );
          if (email) return email[1] === fold(value);
          const phone =
            /^(?:tel|telefon|gsm)\s*:\s*(\+?[\d ().–-]{7,24})$/u.exec(field);
          if (!phone || !/^\+?[\d ().–-]+$/u.test(value)) return false;
          const canonical = (raw: string) =>
            digits(raw).replace(/^(?:90|0)(?=[2-5]\d{9}$)/, "");
          return canonical(phone[1]) === canonical(value);
        },
      );
    })
  )
    return true;
  const parts = person
    ? [page.contactText ?? page.text]
    : [page.text, ...page.links];
  if (/^https?:\/\//i.test(value)) {
    const clean = (raw: string) => {
      try {
        const url = new URL(raw, page.url);
        return url.origin + url.pathname.replace(/\/$/, "") + url.search;
      } catch {
        return "";
      }
    };
    if (!person)
      return [page.url, ...page.links].some(
        (link) => clean(link) === clean(value),
      );
    try {
      if (
        /^\/(?:contact(?:-us)?|contato|fale-conosco|contacto)?\/?$/i.test(
          new URL(value).pathname,
        )
      )
        return false;
    } catch {
      return false;
    }
    return parts.some((part) =>
      [...part.matchAll(/https?:\/\/[^\s<>"']+|(?<!\S)\/[^\s<>"']+/gi)].some(
        (m) =>
          clean(m[0]) === clean(value) &&
          isAssociated(part, m.index!, m.index! + m[0].length),
      ),
    );
  }
  let pattern: RegExp;
  let matches: (candidate: string) => boolean;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    pattern = /[\w.!#$%&'*+\/=?^_`{|}~-]+@[\w-]+(?:\.[\w-]+)+/gi;
    matches = (candidate) => candidate.toLowerCase() === value.toLowerCase();
  } else if (/^\+?[\d\s().\-–]+$/.test(value) && digits(value).length >= 7) {
    pattern = /(?:\+\s*)?(?:\(\d{2,4}\)|\d)[\d\p{Zs}().\-–]{4,}\d/gu;
    const canonical = (number: string) => {
      const plain = digits(number);
      if (/t[üu]rkiye|turkey|土耳其/i.test(country)) {
        if (/^90[2-5]\d{9}$/.test(plain)) return plain.slice(2);
        if (/^0[2-5]\d{9}$/.test(plain)) return plain.slice(1);
      }
      return /brasil|brazil|巴西/i.test(country) &&
        /^55[1-9]\d{9,10}$/.test(plain)
        ? plain.slice(2)
        : plain;
    };
    matches = (candidate) => canonical(candidate) === canonical(value);
  } else return false;
  return parts.some((part) =>
    [...part.matchAll(pattern)].some(
      (m) =>
        matches(m[0]) && isAssociated(part, m.index!, m.index! + m[0].length),
    ),
  );
}

function brazilBusinessContact(page: PublicPage, d: Dossier, contact: Dossier["contacts"][number]) {
  if (!/^https:\/\/(?:www\.)?pdfma\.com\.br\/[\w-]+\/?$/iu.test(page.url) ||
      !/^(?:巴西|brasil|brazil)$/iu.test(d.country) || contact.kind !== "person") return undefined;
  const body = fold(page.text);
  if (!body.includes("preenchidas pela propria empresa")) return false;
  const legal = /razao social (.{4,120}?) nome fantasia /u.exec(body)?.[1];
  if (!legal || ![d.name, ...d.aliases].some(name => entityName(name) === entityName(legal))) return false;
  const contactSection = body.split("atendimento comercial ").slice(1);
  const records = contactSection.map((entry) => {
    const block = entry.split(/localizacao corporativo|informacoes adicionais/u)[0];
    const name = block.split(/e-mail comercial|telefone comercial|celular comercial/u)[0].trim();
    const cell = /celular comercial\s*(?:whatsapp\s*)?(\(?\d{2}\)?\s*\d{4,5}-?\d{4})/u.exec(block)?.[1];
    const shared = /telefone comercial\s*(\(?\d{2}\)?\s*\d{4,5}-?\d{4})/u.exec(block)?.[1];
    return { name, cell, shared };
  });
  const name = fold(contact.name);
  const matches = (channel?: string) => Boolean(channel && sameCardChannel(channel, contact.channel, d.country));
  if (records.some((record) => matches(record.shared))) return false;
  if (records.some((record) => record.name === name && matches(record.cell)) &&
      !records.some((record) => record.name !== name && matches(record.cell))) return true;
  const editorial = body.split("contatos comerciais:").at(-1)?.split("estamos a disposicao")[0] ?? "";
  if (!body.includes("contatos comerciais:") || editorial.length > 1200) return false;
  const cards = [...editorial.matchAll(/([\p{L} ]{5,60}?)\s*[-–]\s*[^()[\]]{3,80}(?:\[email protected\])?\s*[^()\d]{0,8}(\(\d{2}\)\s*\d{4,5}-?\d{4})/gu)];
  return cards.filter(([, , cell]) => matches(cell)).length === 1 &&
    cards.some(([, listed, cell]) => listed.trim() === name && matches(cell));
}

export function applyEvidence(
  d: Dossier,
  pages: ReadonlyMap<string, PublicPage>,
  assessmentQuotes: string[],
) {
  const verifiedSite = d.websiteEvidence && reconcileWebsite(d, pages);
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
    const issuer = fact.entityQuote;
    if (page && quote && (issuer ? [d.name, ...d.aliases].some(subject => sourceRecordSupports(
      page, fact.sourceUrl, subject, fact.quote, issuer, fact.contextQuote ?? "", fact.recordKey))
      : norm(page.text).includes(quote))) return true;
    gap(fact.category, `摘录未通过正文核对：${fact.claim}`, fact.sourceUrl);
    return false;
  });
  d.contacts = d.contacts.filter((contact) => {
    const page = pages.get(contact.sourceUrl);
    const cards =
      page?.personCards?.filter(
        (card) => fold(card.name) === fold(contact.name),
      ) ?? [];
    const card = cards.find(
      (card) =>
        entityName(d.name) === entityName(card.company) &&
        card.channels.some((channel) =>
          sameCardChannel(channel, contact.channel, d.country),
        ),
    );
    const historic = historicalPersonRole(
      d.facts,
      contact.name,
      contact.role,
      contact.sourceUrl,
    );
    const commercial = page && brazilBusinessContact(page, d, contact);
    if (
      page &&
      (commercial || !contactNeedsVerification(contact)) &&
      !(contact.kind === "person" && historic) &&
      (commercial ?? (contact.kind === "person" && cards.length
        ? !!card && !genericMailbox.test(contact.channel)
        : confirmsContact(
            page,
            contact.channel,
            d.country,
            contact.kind === "person" ? contact : undefined,
          )))
    ) {
      if (commercial) {
        if (/现任待核|任职待核|职位待核/u.test(contact.status)) contact.role = "";
        contact.status = "企业公开资料证实具名商务电话，未试通";
      }
      if (card && contact.kind === "person") contact.role = card.role;
      if (
        contact.kind === "person" &&
        contact.role &&
        !card &&
        !confirmsRole(fold(page.text), fold(contact.name), fold(contact.role))
      ) {
        gap(
          "联系渠道",
          `已核实个人联系渠道，职位未通过正文核对：${contact.name}`,
          contact.sourceUrl,
        );
        contact.role = "";
      }
      return true;
    }
    gap(
      "联系渠道",
      `${contact.role || "公开"}联系渠道未通过正文核对`,
      contact.sourceUrl,
    );
    return false;
  });
  if (d.people)
    d.people = d.people.filter((person) => {
      const page = pages.get(person.sourceUrl);
      const quote = fold(person.quote),
        name = fold(person.name);
      if (
        !page ||
        !quote ||
        genericPerson.test(name) ||
        !containsPhrase(quote, name) ||
        !containsPhrase(fold(page.text), quote)
      ) {
        gap(
          "联系渠道",
          `人员姓名或摘录未通过正文核对：${person.name}`,
          person.sourceUrl,
        );
        return false;
      }
      const role = fold(person.role);
      const cards =
        page.personCards?.filter((card) => fold(card.name) === name) ?? [];
      const card = cards.find(
        (card) => entityName(d.name) === entityName(card.company),
      );
      if (cards.length && !card) return false;
      if (card) {
        person.role = card.role;
        return true;
      }
      if (
        formerRole.test(quote) ||
        historicalPersonRole(
          d.facts,
          person.name,
          person.role,
          person.sourceUrl,
        )
      ) {
        gap(
          "联系渠道",
          `来源仅能证明历史任职，当前职务待核实：${person.name}`,
          person.sourceUrl,
        );
        if (formerRole.test(quote)) return false;
        person.role = "";
        return true;
      }
      if (role && !confirmsRole(quote, name, role)) {
        gap(
          "联系渠道",
          `已核实名字，职位未通过正文核对：${person.name}`,
          person.sourceUrl,
        );
        person.role = "";
      }
      return true;
    });
  const knownPeople = new Set(
    (d.people ?? []).map((person) => fold(person.name)),
  );
  for (const person of d.facts.flatMap(legacyPerson)) {
    const page = pages.get(person.sourceUrl);
    if (!page || knownPeople.has(fold(person.name))) continue;
    const cards =
      page.personCards?.filter(
        (card) => fold(card.name) === fold(person.name),
      ) ?? [];
    if (
      cards.length &&
      !cards.some((card) => entityName(card.company) === entityName(d.name))
    )
      continue;
    if (
      historicalPersonRole(d.facts, person.name, person.role, person.sourceUrl)
    )
      person.role = "";
    (d.people ??= []).push(person);
    knownPeople.add(fold(person.name));
  }
  // A verified name can still have omitted channels in the model output.
  // Recover only the explicit mailto/tel fields from that person's own card.
  for (const person of d.people ?? []) {
    const card = pages
      .get(person.sourceUrl)
      ?.personCards?.find(
        (entry) =>
          fold(entry.name) === fold(person.name) &&
          entityName(entry.company) === entityName(d.name),
      );
    for (const channel of card?.channels ?? []) {
      if (
        genericMailbox.test(channel) ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$|^\+?[\d ().–-]{7,24}$/u.test(channel) ||
        d.contacts.some(
          (item) =>
            item.kind === "person" &&
            fold(item.name) === fold(person.name) &&
            sameCardChannel(item.channel, channel, d.country),
        )
      )
        continue;
      d.contacts.push({
        kind: "person",
        name: person.name,
        role: card!.role,
        channel,
        sourceUrl: person.sourceUrl,
        status: "官网个人联系卡原文核实",
      });
    }
  }
  d.addresses = d.addresses.filter((address) => {
    const page = pages.get(address.sourceUrl);
    const value = norm(address.address);
    const contact = verifiedSite && officialContactAddress(d, address, pages);
    if (contact) {
      address.type = "官网公开联系地址";
      address.sourceUrl = contact.url;
      return true;
    }
    if (page && value && norm(page.text).includes(value)) return true;
    gap(
      "主体与地点",
      `地址未通过正文核对：${address.address}`,
      address.sourceUrl,
    );
    return false;
  });
  const siteEvidence = d.websiteEvidence?.sourceUrl;
  const sitePage = siteEvidence && pages.get(siteEvidence);
  if (sitePage && d.website && host(sitePage.url) === host(d.website)) {
    const corporateMailboxes = new Set(sitePage.links.map((link) =>
      /^mailto:\s*([^\s?@]+@[^\s?@]+)(?:\?.*)?$/i.exec(link.trim())?.[1].toLowerCase(),
    ).filter((value): value is string => Boolean(value && genericMailbox.test(value) &&
      value.split("@")[1] === host(d.website))));
    for (const channel of [...corporateMailboxes].slice(0, 2)) {
      if (d.contacts.some((entry) => entry.channel.toLowerCase() === channel)) continue;
      d.contacts.push({ kind: "general", name: d.name, role: "官网企业公共邮箱", channel,
        sourceUrl: siteEvidence!, status: "官网公开联系链接原文" });
    }
  }
  const companyChannels = d.contacts.filter((contact) => contact.kind !== "person");
  d.contacts = d.contacts.filter((contact) => {
    if (contact.kind !== "person" ||
        !companyChannels.some((shared) => sameCardChannel(shared.channel, contact.channel, d.country)))
      return true;
    gap("联系渠道", "与企业公开渠道相同，个人直联未证实", contact.sourceUrl);
    return false;
  });
  const currentProjects = verifyProjectSignals(d, pages);
  // A verified plant address from an actual permit or issuer filing is
  // useful when the submitted address array omitted the operating site.
  for (const project of d.projectSignals ?? []) {
    if (!project.verificationNote || !/厂址|地块|(?:\b(?:plot|survey|village)\b)|(?:\bplant\b.*\bcommission)/iu.test(project.location)) continue;
    if (!d.addresses.some((address) => fold(address.address) === fold(project.location)))
      d.addresses.push({ type: "项目厂址", address: project.location, sourceUrl: project.sourceUrl });
  }
  const projectProof = activeDevelopmentProject(d);
  if (projectProof) {
    const { sourceUrl, quote, eventDate, location, equipment } = projectProof;
    for (const [category, claim] of [
      ["主体与地点", `采购或投资披露确认主体及项目地：${d.name} · ${location}`],
      ["业务与设备场景", `项目明确涉及的设备：${equipment}`],
    ] as const) {
      if (!hasEvidence(d, category))
        d.facts.push({ category, claim, kind: "fact", sourceUrl, quote, eventDate });
    }
    if (hasEvidence(d, "主体与地点") && hasEvidence(d, "业务与设备场景")) d.match = "matched";
  }
  reconcileVerifiedSummary(d);
  reconcileScore(d, assessmentQuotes, pages, currentProjects, projectProof);
  d.grade =
    d.score === null
      ? "待评估"
      : d.score >= 7
        ? "优先开发"
        : d.score >= 4
          ? "常规开发"
          : "观察";
  const letter =
    d.score === null
      ? "C1"
      : d.score >= 8
        ? "AA"
        : d.score >= 7
          ? "A"
          : d.score >= 4
            ? "B"
            : "C";
  d.tags = d.tags.filter((tag) => {
    const grade =
      /^(?:(?:客户等级|开发等级|评级|等级)[：:\s]*)?(?:(AA|A|B|C1|C)(?:级|类)?(?:客户)?[\s(（：:/-]*)?(优先开发|常规开发|观察|待评估|待核实|待核)?(?:客户)?[）)]?$/i.exec(
        tag.trim(),
      );
    if (!grade) return true;
    if (!grade[1] && /^待核(?:实)?$/.test(tag.trim())) return true;
    const label = grade[2]?.replace(/^待核(?:实)?$/, "待评估");
    return (
      (!grade[1] || grade[1].toUpperCase() === letter) &&
      (!label || label === d.grade)
    );
  });
  return d;
}

type Fact = Dossier["facts"][number];
const scoringCategory = (category: Fact["category"]) =>
  category !== "主体与地点" && category !== "联系渠道";
// Use source language for the evidence left after a loss. A translated claim
// alone cannot turn a directory entry, a sale offer or a closed tender into demand.
const industrialAsset =
  /\b(?:plants?|factor(?:y|ies)|production lines?|equipment|machinery|batching|usinas?|fabricas?|centra(?:l|is)|linhas? de producao|equipamentos?|plantas?|planta de produccion|usines?|centrales?|equipements?|beton santrali|uretim hatti)\b|厂站|工厂|生产线|设备|搅拌站/;
const production =
  /\b(?:operat(?:e[sd]?|ing)|owns?|manufactur(?:es?|ing)|produc(?:e[sd]?|ing)|operamos|opera(?:m|n)?|possui|possuimos|cont(?:a|amos) com|fabricamos|produz(?:imos)?|nossas? (?:usinas?|centra(?:l|is))|exploite|exploitons|produisons|produce(?:n|mos)?)\b|投产|运营|生产|制造/;
const disqualifying =
  /\b(?:not|never|no (?:longer|plans?|intention|opera|produce)|closed|cancel\w*|expired|suspended|awarded|encerrad\w*|desativad\w*|suspens\w*|adjudicad\w*|nao|sin|ferme\w*)\b|未计划|未生产|已关闭|已取消|无采购|停产|已授标/;
const procurementAction =
  /\b(?:invites? (?:tenders?|bids?)|request for (?:quotation|proposal|bids?)|seeking (?:bids|quotes|quotations)|open tender|approved (?:an? |the )?(?:expansion|investment)|licitacao (?:aberta|para (?:a )?(?:aquisicao|compra))|edital (?:de |para )?(?:aquisicao|compra)|recebendo propostas|aprov\w* (?:a |o )?(?:expansao|investimento)|licitacion abierta|appel d.offres)\b|采购招标|公开招标|正在采购|批准扩建/;
function host(raw: string) {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}
function corporateSource(website: string, url: string) {
  const official = host(website);
  const source = host(url);
  return !!official && (source === official || source.endsWith("." + official));
}
function recentDatedFact(fact: Fact) {
  const dated = /^(\d{4})(?:-\d{2}(?:-\d{2})?)?$/.exec(fact.eventDate.trim());
  if (!dated || !fact.quote.includes(dated[1])) return false;
  const date = Date.parse(fact.eventDate);
  return (
    Number.isFinite(date) &&
    date <= Date.now() &&
    Date.now() - date < 2 * 366 * 86400000
  );
}

function structuredProject(
  d: Dossier,
  verified: Fact[],
  pages: ReadonlyMap<string, PublicPage>,
) {
  const b = d.opportunityBasis;
  if (!b) return;
  const project = verified.find(
    (f) =>
      f.category === "项目与采购角色" &&
      f.sourceUrl === b.sourceUrl &&
      norm(f.quote) === norm(b.projectQuote),
  );
  const date = verified.find(
    (f) =>
      (f.category === "项目与采购角色" || f.category === "相关业务活跃") &&
      f.sourceUrl === b.sourceUrl &&
      norm(f.quote) === norm(b.dateQuote) &&
      recentDatedFact(f),
  );
  if (
    !project ||
    !date ||
    disqualifying.test(fold(project.quote)) ||
    (project.eventDate && project.eventDate !== date.eventDate)
  )
    return;
  const buyer = fold(b.buyer),
    action = fold(b.action),
    asset = fold(b.asset);
  if (
    !buyer ||
    ![d.name, ...d.aliases].some((name) => fold(name) === buyer) ||
    ![action, asset].every(
      (part) => /\p{L}/u.test(part) && !/[;；。!?！？]|\.(?:\s|$)/u.test(part),
    ) ||
    new Set([buyer, action, asset]).size !== 3
  )
    return;
  // Bind all three source spans into the buyer's single clause. Taking a
  // buyer from one sentence and a procurement verb from another cannot pass.
  const join = "[\\s,:：、–—-]*";
  const clause = new RegExp(
    `${escape(buyer)}${join}(?:${escape(action)}${join}${escape(asset)}|${escape(asset)}${join}${escape(action)})`,
    "u",
  );
  const projectText = fold(project.quote);
  const match = clause.exec(projectText);
  if (
    !match ||
    !containsPhrase(projectText, match[0]) ||
    /\b(?:supplies|sells|fornece|vende|reports|reported)\b|尚未|未证实|供货商|仅供货/.test(
      action,
    ) ||
    /^(?:is|are|has|owns?|operates?|possui|opera|est|ist|e|为|是|有|运营)$/.test(
      action,
    ) ||
    /(?:尚未|无法|不能).{0,8}(?:确认|证实).{0,9}(?:采购|扩建)|采购主体待核/.test(
      project.claim,
    )
  )
    return;
  if (date !== project && norm(date.quote) !== norm(project.quote)) {
    // An adjacent dateline is usable. An unrelated date elsewhere on the
    // same website, even in the same long source page, is insufficient.
    const full = fold(pages.get(b.sourceUrl)?.text || "");
    const dateline = fold(date.quote);
    const boundary = "[\\s,.:：|;–—-]*";
    if (
      !projectText.includes(dateline) &&
      (dateline.length > 110 ||
        !new RegExp(
          `(?:${escape(dateline)}${boundary}${escape(projectText)}|${escape(projectText)}${boundary}${escape(dateline)})`,
          "u",
        ).test(full))
    )
      return;
  }
  return project;
}
function strongProject(fact: Fact, d: Dossier) {
  const text = fold(fact.quote);
  if (
    fact.category !== "项目与采购角色" ||
    !industrialAsset.test(text) ||
    disqualifying.test(text)
  )
    return false;
  // On a third-party site, a tender by another company cannot establish this
  // prospect's role. Require an identified buyer in the procurement clause.
  const action = procurementAction.exec(text);
  if (!action) return false;
  const before = text.slice(0, action.index);
  const owned = [d.name, ...d.aliases].some((raw) => {
    const name = fold(raw);
    return (
      name.length >= 2 &&
      containsPhrase(before, name) &&
      /^[\s,:—-]*(?:(?:has|announces|publishes|issued|abriu|publicou|anuncia|lançou|lancou|a|o|um|uma|the)\s+){0,3}$/.test(
        before.slice(before.lastIndexOf(name) + name.length),
      )
    );
  });
  const firstPerson =
    corporateSource(d.website, fact.sourceUrl) &&
    /\b(?:we|our|nossa|nosso|estamos|nous|notre)\s*$|我司$|本公司$/.test(
      before,
    );
  if (!owned && !firstPerson) return false;
  return recentDatedFact(fact);
}
function operatingEvidence(fact: Fact, d: Dossier) {
  const text = fold(fact.quote);
  return (
    scoringCategory(fact.category) &&
    (corporateSource(d.website, fact.sourceUrl) ||
      [d.name, ...d.aliases].some((name) =>
        containsPhrase(text, fold(name)),
      )) &&
    (industrialAsset.test(text) ||
      /\b(?:concreto|concrete|precast|pre-moldados|beton|hormigon)\b|预制构件|混凝土/.test(
        text,
      )) &&
    production.test(text) &&
    !disqualifying.test(text) &&
    !/\b(?:customers?|clients?|clientes?|plan to|aim to|intend to|pretende|planeja)\b|计划生产|拟建/.test(
      text,
    )
  );
}

function activeDevelopmentProject(d: Dossier) {
  const assessment = d.purchaseAssessment;
  const item = assessment?.focus;
  if (!item || d.match === "excluded" || d.gaps.some((g) => g.category !== "联系渠道" && blockingConflict(d, g)))
    return;
  const source = host(item.sourceUrl);
  const official = corporateSource(d.website, item.sourceUrl) ||
    source === "kap.org.tr" || /\.(?:gov|gob)(?:\.[a-z]{2})?$/.test(source);
  if (!official || !industrialAsset.test(fold(item.equipment)) ||
      ![d.name, ...d.aliases].some((name) => fold(name) === fold(item.buyer) && name.trim()))
    return;
  if (assessment.category === "open" && assessment.score === 9) return item;
  const age = Date.now() - Date.parse(item.eventDate);
  if (item.stage !== "investment" || assessment.category !== "project" ||
      !Number.isFinite(age) || age < 0 || age > 366 * 86400000) return;
  const text = fold(item.quote);
  const approved = /approved (?:the |an? )?(?:equipment purchase|purchase|equipment budget)|equipment budget (?:was )?approved|(?:satin alma|ekipman butcesi).{0,25}onaylan|satin alma karari|aprov\w* (?:a |o )?(?:compra|orcamento de (?:equipamentos?|compra))|已批准.{0,15}(?:采购|设备预算)/u;
  const permitOnly = /(?:environmental|planning) (?:permit|approval)|ced (?:olumlu|gerekli)|环评|许可/u;
  if (approved.test(text) && !permitOnly.test(text)) return item;
}

function reconcileScore(
  d: Dossier,
  quotes: string[],
  pages: ReadonlyMap<string, PublicPage>,
  currentProjects: NonNullable<Dossier["projectSignals"]>,
  projectProof?: NonNullable<Dossier["purchaseAssessment"]>["focus"],
) {
  const keys = new Set(quotes.map(norm));
  const verified = d.facts.filter(
    (fact) =>
      fact.kind === "fact" &&
      keys.has(norm(fact.quote)) &&
      hasEvidence(d, fact.category),
  );
  const surviving = new Set(verified.map((fact) => norm(fact.quote)));
  const allSurvive = keys.size > 0 && keys.size === surviving.size;
  const business = verified.filter((fact) => scoringCategory(fact.category));
  const projects = new Set(business.filter((fact) => strongProject(fact, d)));
  const structured = structuredProject(d, verified, pages);
  if (structured) projects.add(structured);
  else if (d.opportunityBasis) d.opportunityBasis = null;
  const stopped = currentProjects.filter((item) =>
    ["installed", "awarded", "cancelled", "rental", "transfer", "closed"].includes(item.stage) ||
    (item.stage === "open" && d.purchaseAssessment?.category !== "open" && !!item.deadline &&
      item.deadline < new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date())),
  );
  for (const project of projects) {
    if (!stopped.some((item) => isSameProjectEvidence(project.quote, item))) continue;
    projects.delete(project);
    if (structured === project) d.opportunityBasis = null;
  }
  const conflict = d.gaps.some(
    (gap) => gap.category !== "联系渠道" && blockingConflict(d, gap),
  );
  const original = d.score;
  if (projectProof && !conflict && d.match === "matched") {
    const cap = projectProof.stage === "open" ? 9 : 7;
    const floor = cap === 9 ? 8 : cap;
    d.score = Math.min(Math.max(original ?? floor, floor), cap);
    d.reasons = [d.purchaseAssessment!.explanation];
    d.assessmentEvidence = [{ category: "项目与采购角色",
      sourceUrl: projectProof.sourceUrl, quote: projectProof.quote }];
    return;
  }
  let retained = business;
  if (
    original === null ||
    d.match !== "matched" ||
    conflict ||
    !business.length
  )
    d.score = null;
  else if (!allSurvive || (original >= 7 && !projects.size)) {
    retained = business.filter(
      (fact) => projects.has(fact) || operatingEvidence(fact, d),
    );
    d.score = retained.length ? Math.min(original, allSurvive ? 5 : 4) : null;
    d.reasons =
      d.score === null
        ? []
        : [
            ...new Set(
              retained.map(
                (fact) =>
                  `已核实的${projects.has(fact) ? "采购" : "经营"}依据：${fact.quote}`,
              ),
            ),
          ];
  }
  if (d.score === null) d.reasons = [];
  d.assessmentEvidence =
    d.score === null
      ? []
      : retained.map(({ category, sourceUrl, quote }) => ({
          category,
          sourceUrl,
          quote,
        }));
}

type Category = Dossier["facts"][number]["category"];

function blockingConflict(d: Dossier, gap: Dossier["gaps"][number]) {
  if (gap.status !== "信息冲突") return false;
  if (gap.category !== "主体与地点") return true;
  const issue = fold(gap.detail);
  const streetOnly =
    /门牌|邮编|邮政编码|街道号|通信地址|邮寄地址|办公地址|办公室地址|postal code|postcode|street number|office address|cep\b/.test(
      issue,
    ) &&
    !/同名|主体|运营|法人|归属|集团|城市|国家|跨区|不同州|不同市|厂站|工厂|ownership|jurisdiction|\bcity\b|country/.test(
      issue,
    );
  const city = fold(d.city),
    country = fold(d.country),
    name = fold(d.name);
  if (!streetOnly || !name || !city || !country) return true;
  // Only the address detail remains disputed when a verified identity quote
  // identifies this company in the same city as a verified domestic address.
  const countries = /^(巴西|brasil|brazil)$/.test(country)
    ? ["巴西", "brasil", "brazil"]
    : [country];
  const identity = d.facts.filter((fact) => {
    const text = fold(fact.quote);
    return (
      fact.kind === "fact" &&
      fact.category === "主体与地点" &&
      containsPhrase(text, name) &&
      containsPhrase(text, city)
    );
  });
  return !identity.some((fact) =>
    d.addresses.some((address) => {
      const text = fold(address.address);
      return (
        containsPhrase(text, city) &&
        countries.some(
          (c) => containsPhrase(text, c) || containsPhrase(fold(fact.quote), c),
        )
      );
    }),
  );
}

function hasEvidence(d: Dossier, category: Category) {
  return (
    d.facts.some(
      (fact) => fact.kind === "fact" && fact.category === category,
    ) &&
    !d.gaps.some(
      (item) =>
        item.category === category &&
        (blockingConflict(d, item) ||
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
  readPage: typeof readPublic = readPublic,
  review?: { pages: Map<string, PublicPage>; urls?: string[] },
) {
  const facts = d.facts.filter((fact) => fact.kind === "fact");
  const scoreQuotes = new Set(assessmentQuotes.map(norm));
  const peopleUrls = (d.people ?? []).map((person) => person.sourceUrl);
  const websiteUrl = d.websiteEvidence?.sourceUrl;
  const contactUrls = d.contacts.map((contact) => contact.sourceUrl);
  const namedContactUrls = new Set(
    d.contacts
      .filter((contact) => contact.kind === "person")
      .map((contact) => contact.sourceUrl),
  );
  const projectUrls = (d.projectSignals ?? []).flatMap((signal) =>
    signal.stage === "permit" ? [completeAuthorityDocument(signal.sourceUrl), signal.sourceUrl] : [signal.sourceUrl]);
  const urls = [
    ...new Set(
      [
        ...facts.map((fact) => fact.sourceUrl),
        ...peopleUrls,
        ...contactUrls,
        ...(websiteUrl ? [websiteUrl] : []),
        ...d.addresses.map((address) => address.sourceUrl),
        ...(d.disclosures ?? []).map((item) => item.sourceUrl),
        ...projectUrls,
        ...(review?.urls ?? []),
      ].filter(Boolean),
    ),
  ];
  const priority = new Set([
    ...(websiteUrl ? [websiteUrl] : []),
    ...peopleUrls,
    ...namedContactUrls,
    ...projectUrls,
    ...facts
      .filter((f) => scoreQuotes.has(norm(f.quote)))
      .map((f) => f.sourceUrl),
    ...urls.filter((url) => corporateSource(d.website, url)),
  ]);
  urls.sort((a, b) => Number(priority.has(b)) - Number(priority.has(a)));
  const fetch = async (url: string) => {
    const read = () =>
      readPage(url, signal, !!review || namedContactUrls.has(url));
    try {
      return await read();
    } catch (error) {
      signal.throwIfAborted();
      if (!priority.has(url) || error instanceof CachedSourceError || !transientReadError.test(String(error))) throw error;
      await sleep(300, undefined, { signal });
      signal.throwIfAborted();
      return read();
    }
  };
  const pages = review?.pages ?? new Map<string, PublicPage>();
  const pending = urls.filter((url) => !pages.has(url));
  const queue = pending.values();
  let stopped = false;
  const verifyPage = async (url: string) => {
    signal.throwIfAborted();
    let result: PublicPage;
    try {
      result = await fetch(url);
    } catch (error) {
      signal.throwIfAborted();
      await store.event(id, "source_error", `读取失败：${url}`, {
        error: String(error),
        cached: error instanceof CachedSourceError,
      });
      return;
    }
    signal.throwIfAborted();
    const page = protectResearchValue({
      ...result,
      title: cleanSourceText(result.title),
      text: cleanSourceText(result.text),
      contactText:
        result.contactText === undefined
          ? undefined
          : cleanSourceText(result.contactText),
      contactRecords: result.contactRecords?.map(cleanSourceText),
    });
    pages.set(url, page);
    if (page.readVia)
      await store.event(id, "source_read", `备用路径读取原始正文：${url}`, {
        via: page.readVia,
      });
    await store.db.query(
      "INSERT INTO sources(id,run_id,url,title,excerpt,hash,status) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        randomUUID(),
        id,
        cleanSourceText(url),
        page.title,
        page.text.slice(0, 50000),
        createHash("sha256").update(page.text).digest("hex"),
        "read",
      ],
    );
  };
  const outcomes = await Promise.allSettled(
    Array.from({ length: Math.min(4, pending.length) }, async () => {
      try {
        while (!stopped) {
          const next = queue.next();
          if (next.done) break;
          await verifyPage(next.value);
        }
      } catch (error) {
        stopped = true;
        throw error;
      }
    }),
  );
  const failure = outcomes.find((outcome) => outcome.status === "rejected");
  if (failure) throw failure.reason;
  signal.throwIfAborted();
  if (
    d.website &&
    d.websiteEvidence &&
    !hasWebsiteEvidence(d, pages)
  ) {
    // Use known pages first, then at most two legal links from those sources.
    // The original evidence attempt and failures remain in the source log.
    if (
      !urls.includes(d.website) &&
      !pages.has(d.website) &&
      ![...pages.values()].some((page) => corporateSource(d.website, page.url))
    ) {
      await verifyPage(d.website);
    }
    if (!hasWebsiteEvidence(d, pages)) await Promise.all(
      websiteLegalLinks(d.website, pages)
        .filter((url) => !urls.includes(url) && !pages.has(url))
        .map(verifyPage),
    );
  }
  if (d.website && hasWebsiteEvidence(d, pages) && !urls.includes(d.website) && !pages.has(d.website) &&
      /^(?:brasil|brazil|巴西)$/iu.test(d.country.trim()) &&
      d.addresses.some(address => host(address.sourceUrl) === host(d.website) &&
        /^(?:r(?:\.|ua)?|av(?:\.|enida)?)\s+/iu.test(address.address.trim()) &&
        /\b\d{5}[- ]?\d{3}\b/u.test(address.address) && !officialContactAddress(d, address, pages)))
    await verifyPage(d.website);
  return applyEvidence(d, pages, assessmentQuotes);
}
