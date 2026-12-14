import { readerProvider } from "./read"
import { sourceHost } from "../site"

export type ScreenItem = { name: string; website: string; address: string }

function fold(name: string): string {
  return name.normalize("NFKD").replace(/\s+/g, " ").trim().toLowerCase()
}

export function namesToDrop(raw: string, names: string[]): string[] {
  const trimmed = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim()
  const start = trimmed.indexOf("{")
  const end = trimmed.lastIndexOf("}")
  if (start < 0 || end <= start) return []
  let data: unknown
  try {
    data = JSON.parse(trimmed.slice(start, end + 1))
  } catch {
    return []
  }
  const drop = (data as { drop?: unknown }).drop
  if (!Array.isArray(drop)) return []
  const known = new Map(names.map((name) => [fold(name), name]))
  const chosen: string[] = []
  for (const item of drop) {
    if (typeof item !== "string") continue
    const hit = known.get(fold(item))
    if (hit && !chosen.includes(hit)) chosen.push(hit)
  }
  if (names.length > 1 && chosen.length / names.length > 0.85) return []
  return chosen
}

export function withoutDropped<T extends { name: string }>(companies: T[], dropped: string[]): T[] {
  const gone = new Set(dropped.map(fold))
  return companies.filter((company) => !gone.has(fold(company.name)))
}

async function complete(url: string, key: string, model: string, packet: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "你在核对一份客户名单。只保留在指定国家经营该行业工厂、粉磨站或一体化水泥厂的公司。协会、设备商、招聘页、新闻标题、排行榜、认证表头、排放数据和报告题目都要剔除。不能从标题或摘要里的“水泥、工厂、企业”就认定是客户。证据看名字、网址和地址，看不出它在该国经营这个行业，就放进 drop。drop 里的名字必须和输入完全一致。只返回 JSON：{\"drop\":[]}",
        },
        { role: "user", content: packet },
      ],
    }),
    signal,
  })
  if (!response.ok) return ""
  const data = (await response.json()) as { choices?: { message?: { content?: string } }[] }
  return data.choices?.[0]?.message?.content || ""
}

function packet(items: ScreenItem[], industry: string, country: string): string {
  const lines = items.map((item, index) => {
    const host = sourceHost(item.website)
    const address = item.address.replace(/\s+/g, " ").trim().slice(0, 80)
    return `${index + 1}. ${item.name}${host ? ` | ${host}` : ""}${address ? ` | ${address}` : ""}`
  })
  return `行业：${industry}\n国家或地区：${country}\n${lines.join("\n")}`
}

export async function screenCompanies<T extends ScreenItem>(
  companies: T[],
  industry: string,
  country: string,
  signal?: AbortSignal,
): Promise<{ kept: T[]; removed: number; skipped: boolean }> {
  const provider = readerProvider()
  if (!provider || companies.length === 0) return { kept: companies, removed: 0, skipped: !provider }
  const dropped: string[] = []
  const size = 30
  const batches: T[][] = []
  for (let index = 0; index < companies.length; index += size) batches.push(companies.slice(index, index + size))
  let cursor = 0
  const worker = async () => {
    while (cursor < batches.length) {
      if (signal?.aborted) {
        const aborted = new Error("aborted")
        aborted.name = "AbortError"
        throw aborted
      }
      const batch = batches[cursor]
      cursor += 1
      const body = packet(batch, industry, country)
      try {
        const content =
          provider === "deepseek"
            ? await complete(
                "https://api.deepseek.com/chat/completions",
                process.env.DEEPSEEK_API_KEY!.trim(),
                process.env.DEEPSEEK_MODEL?.trim() || "deepseek-chat",
                body,
                signal,
              )
            : await complete(
                "https://open.bigmodel.cn/api/paas/v4/chat/completions",
                process.env.GLM_API_KEY!.trim(),
                process.env.GLM_MODEL?.trim() || "glm-4-plus",
                body,
                signal,
              )
        dropped.push(...namesToDrop(content, batch.map((item) => item.name)))
      } catch (error) {
        if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
          const aborted = new Error("aborted")
          aborted.name = "AbortError"
          throw aborted
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(2, batches.length) }, () => worker()))
  const kept = withoutDropped(companies, dropped)
  return { kept, removed: companies.length - kept.length, skipped: false }
}
