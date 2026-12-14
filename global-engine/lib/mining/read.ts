import {recordRead} from "../../events"
export type ReadFacts = {
  phones: string[]
  emails: string[]
  contacts: { name: string; title: string; phone: string; email: string }[]
}

const EMPTY: ReadFacts = { phones: [], emails: [], contacts: [] }

export function pagePlain(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#\d+;/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

export function readerProvider(env: Record<string,string|undefined> = process.env): "deepseek" | "glm" | "" {
  if (env.DEEPSEEK_API_KEY?.trim()) return "deepseek"
  if (env.GLM_API_KEY?.trim()) return "glm"
  return ""
}

function digits(value: string): string {
  return value.replace(/\D/g, "")
}

export function acceptRead(source: string, raw: ReadFacts): ReadFacts {
  const flat = source.replace(/\s+/g, " ")
  const lower = flat.toLowerCase()
  const sourceDigits = digits(source)
  const emails = raw.emails
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.includes("@") && lower.includes(email))
  const phones = raw.phones
    .map((phone) => phone.trim())
    .filter((phone) => {
      const value = digits(phone)
      return value.length >= 8 && value.length <= 15 && sourceDigits.includes(value)
    })
  const phoneSet = new Set(phones.map(digits))
  const emailSet = new Set(emails)
  const contacts = raw.contacts
    .map((contact) => ({
      name: contact.name.trim(),
      title: contact.title.trim(),
      phone: contact.phone.trim(),
      email: contact.email.trim().toLowerCase(),
    }))
    .filter((contact) => contact.name.length >= 2 && lower.includes(contact.name.toLowerCase()))
    .map((contact) => ({
      name: contact.name,
      title: contact.title,
      phone: phoneSet.has(digits(contact.phone)) ? contact.phone : "",
      email: emailSet.has(contact.email) ? contact.email : "",
    }))
  return {
    phones: [...new Set(phones)].slice(0, 6),
    emails: [...new Set(emails)].slice(0, 6),
    contacts: contacts.slice(0, 5),
  }
}

export function parseReadJson(raw: string): ReadFacts {
  const trimmed = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim()
  const start = trimmed.indexOf("{")
  const end = trimmed.lastIndexOf("}")
  if (start < 0 || end <= start) return EMPTY
  let data: unknown
  try {
    data = JSON.parse(trimmed.slice(start, end + 1))
  } catch {
    return EMPTY
  }
  if (!data || typeof data !== "object") return EMPTY
  const record = data as Record<string, unknown>
  const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [])
  const contacts = Array.isArray(record.contacts)
    ? record.contacts.map((item) => {
        const contact = item as Record<string, unknown>
        return {
          name: typeof contact?.name === "string" ? contact.name : "",
          title: typeof contact?.title === "string" ? contact.title : "",
          phone: typeof contact?.phone === "string" ? contact.phone : "",
          email: typeof contact?.email === "string" ? contact.email : "",
        }
      })
    : []
  return { phones: strings(record.phones), emails: strings(record.emails), contacts }
}

async function complete(url: string, key: string, model: string, source: string): Promise<string> {
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "你只从用户给出的公开原文提取目标公司的工作联系方式和具名管理人员。姓名使用完整人名并与职位对应；其他公司任职者、句子片段及部门不列作人员。公司公邮、总机单列，不分配给个人。电话、邮箱、联系人姓名必须逐字出现在原文里。原文没有的字段用空数组或空字符串。不要推测，不要补全。只返回 JSON：{\"phones\":[],\"emails\":[],\"contacts\":[{\"name\":\"\",\"title\":\"\",\"phone\":\"\",\"email\":\"\"}]}",
        },
        { role: "user", content: source.slice(0, 14000) },
      ],
    }),
    signal: AbortSignal.timeout(20000),
  })
  recordRead(url,response.ok?"原文模型提取":"原文模型调用异常",response.status)
  if (!response.ok) return ""
  const data = (await response.json()) as { choices?: { message?: { content?: string } }[] }
  return data.choices?.[0]?.message?.content || ""
}

export async function readCompanyPages(
  companyName: string,
  source: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ provider: "deepseek" | "glm" | ""; facts: ReadFacts }> {
  const provider = readerProvider(env)
  const plain = pagePlain(source)
  if (!provider || plain.length < 40) return { provider: "", facts: EMPTY }
  const packet = `公司：${companyName}\n\n${plain}`
  try {
    const content =
      provider === "deepseek"
        ? await complete("https://api.deepseek.com/chat/completions", env.DEEPSEEK_API_KEY!.trim(), env.DEEPSEEK_MODEL?.trim() || "deepseek-chat", packet)
        : await complete(
            "https://open.bigmodel.cn/api/paas/v4/chat/completions",
            env.GLM_API_KEY!.trim(),
            env.GLM_MODEL?.trim() || "glm-4-plus",
            packet,
          )
    if (!content) return { provider, facts: EMPTY }
    return { provider, facts: acceptRead(plain, parseReadJson(content)) }
  } catch {
    if(provider==="deepseek")recordRead("https://api.deepseek.com/chat/completions","原文模型响应异常")
    return { provider, facts: EMPTY }
  }
}
