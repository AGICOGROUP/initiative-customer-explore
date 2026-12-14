import {recordRead} from "../events"
import { lookup } from "node:dns/promises"

const USER_AGENT = "HuanqiuTuoke/1.0 (public company research; contact: research@localhost)"

function isPrivateAddress(address: string): boolean {
  const host = address.toLowerCase().replace(/^\[|\]$/g, "")
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true
  if (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) return true
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return false
  const parts = match.slice(1).map(Number)
  if (parts.some((part) => part > 255)) return true
  const [a, b] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  return false
}

export async function assertPublicHttpUrl(raw: string): Promise<URL> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error("invalid-url")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("protocol")
  if (url.username || url.password) throw new Error("credentials")
  if (isPrivateAddress(url.hostname)) throw new Error("private")
  const records = await lookup(url.hostname, { all: true })
  if (records.length === 0 || records.some((record) => isPrivateAddress(record.address))) {
    throw new Error("private-dns")
  }
  return url
}

export async function fetchText(
  raw: string,
  options?: { timeoutMs?: number; maxBytes?: number; accept?: string },
): Promise<{ url: string; status: number; text: string; contentType: string } | null> {
  const timeoutMs = options?.timeoutMs ?? 12000
  const maxBytes = options?.maxBytes ?? 700_000
  let current = raw
  for (let hop = 0; hop < 4; hop += 1) {
    let url: URL
    try {
      url = await assertPublicHttpUrl(current)
    } catch {
      return null
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(url, {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": USER_AGENT,
          Accept: options?.accept ?? "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8,fr;q=0.7",
        },
      })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location")
        if (!location) return null
        current = new URL(location, url).toString()
        continue
      }
      if (!response.ok || !response.body) {recordRead(url.href,"HTTP 未成功",response.status);return null}
      const contentType = response.headers.get("content-type") || ""
      if (/image|audio|video|pdf|zip|octet-stream/i.test(contentType)) return null
      const reader = response.body.getReader()
      const chunks: Buffer[] = []
      let received = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        received += value.byteLength
        if (received > maxBytes) {
          const keep = value.byteLength - (received - maxBytes)
          if (keep > 0) chunks.push(Buffer.from(value.subarray(0, keep)))
          await reader.cancel()
          break
        }
        chunks.push(Buffer.from(value))
      }
      recordRead(url.href,"已读取",response.status,Math.min(received,maxBytes))
      return {
        url: url.toString(),
        status: response.status,
        text: Buffer.concat(chunks).toString("utf8"),
        contentType,
      }
    } catch {
      recordRead(url.href,"网络或读取异常")
      return null
    } finally {
      clearTimeout(timer)
    }
  }
  return null
}

export function hostOf(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, "").toLowerCase()
  } catch {
    return ""
  }
}

const allowedHosts = new Map<string, number>()

export function publicHttpUrl(raw: string): string {
  try {
    const url = new URL(raw)
    if (url.protocol !== "http:" && url.protocol !== "https:") return ""
    if (url.username || url.password) return ""
    return url.toString()
  } catch {
    return ""
  }
}

export function allowWebsite(raw: string) {
  const host = hostOf(raw)
  if (!host) return
  allowedHosts.set(host, Date.now() + 20 * 60 * 1000)
}

export function websiteAllowed(raw: string): boolean {
  const host = hostOf(raw)
  if (!host) return false
  const expiry = allowedHosts.get(host) || 0
  if (expiry < Date.now()) {
    allowedHosts.delete(host)
    return false
  }
  return true
}

export function originOf(raw: string): string {
  try {
    return new URL(raw).origin
  } catch {
    return ""
  }
}
