import { createInterface } from "node:readline";
import { protectResearchText, protectResearchValue } from "./research-privacy";

type Result = { title: string; url: string; excerpt: string };
type Gateway = {
  search(query: string, signal: AbortSignal): Promise<Result[]>;
  read(url: string, signal: AbortSignal): Promise<{ title: string; url: string; text: string; links: string[] }>;
};
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const tools = [
  { name: "search_public", description: "搜索公开企业、项目和行业资料。输入只写公开业务关键词。",
    annotations: readOnly,
    inputSchema: { type: "object", properties: { query: { type: "string", maxLength: 300 } }, required: ["query"] } },
  { name: "read_public", description: "读取公开网页或 PDF 正文。可用 #page=数字读取明确的 PDF 页。",
    annotations: readOnly,
    inputSchema: { type: "object", properties: { url: { type: "string", maxLength: 2048 } }, required: ["url"] } },
];

function publicLink(raw: string, base?: string) {
  try {
    const url = new URL(raw, base);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        /\[.+(?:removido|pessoal)/iu.test(protectResearchText(decodeURIComponent(url.href)))) return "";
    return url.href;
  } catch { return ""; }
}

export async function callResearchTool(gateway: Gateway, name: string, args: Record<string, unknown>) {
  const signal = AbortSignal.timeout(22000);
  if (name === "search_public") {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query || query.length > 300 || protectResearchText(query) !== query) throw Error("搜索请求只接受公开业务关键词");
    const rows = await gateway.search(query, signal);
    return { results: rows.map((row) => ({
      title: protectResearchText(row.title),
      url: publicLink(row.url),
      excerpt: protectResearchText(row.excerpt),
    })).filter((row) => row.url).slice(0, 8) };
  }
  if (name === "read_public") {
    const url = typeof args.url === "string" && args.url.length <= 2048 ? publicLink(args.url) : "";
    if (!url) throw Error("来源 URL 无效");
    const page = protectResearchValue(await gateway.read(url, signal));
    return { title: page.title, url: publicLink(page.url), text: page.text.slice(0, 48000),
      links: [...new Set(page.links.map((link) => publicLink(link, page.url)).filter(Boolean))].slice(0, 35) };
  }
  throw Error("未授权工具");
}

export async function serveResearchGateway(gateway: Gateway) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (response: unknown) => process.stdout.write(JSON.stringify(response) + "\n");
  for await (const line of lines) {
    let request;
    try { request = JSON.parse(line); } catch { continue; }
    const { id, method, params } = request ?? {};
    if (id === undefined) continue;
    const envelope = { jsonrpc: "2.0", id };
    if (method === "initialize") {
      send({ ...envelope, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} },
        serverInfo: { name: "agico-public", version: "1.0.0" } } });
    } else if (method === "ping") send({ ...envelope, result: {} });
    else if (method === "tools/list") send({ ...envelope, result: { tools } });
    else if (method === "tools/call") {
      try {
        const result = await callResearchTool(gateway, params?.name, params?.arguments ?? {});
        send({ ...envelope, result: { content: [{ type: "text", text: JSON.stringify(result) }] } });
      } catch {
        send({ ...envelope, result: { isError: true, content: [{ type: "text", text: "公开来源不可用，或请求不符合只读公开资料范围。" }] } });
      }
    } else send({ ...envelope, error: { code: -32601, message: "Method not found" } });
  }
}
