import { clampRunLimit } from "@/lib/limits"
import { discoverCompanies } from "@/lib/mining/discover"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"
export const maxDuration = 300

let active = 0

export async function POST(request: Request) {
  if (active >= 2) {
    return NextResponse.json({ message: "已有挖掘任务在进行，请等这一轮结束再开始。" }, { status: 429 })
  }
  let body: { country?: unknown; industry?: unknown; limit?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ message: "请求格式不对。" }, { status: 400 })
  }
  const country = typeof body.country === "string" ? body.country.trim() : ""
  const industry = typeof body.industry === "string" ? body.industry.trim() : ""
  const limit = clampRunLimit(body.limit)
  if (country.length < 1 || country.length > 60 || industry.length < 1 || industry.length > 60) {
    return NextResponse.json({ message: "请填写国家或地区，以及企业领域，每项不超过 60 个字。" }, { status: 400 })
  }

  active += 1
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: unknown) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
      }
      try {
        const result = await discoverCompanies(country, industry, limit, {
          signal: request.signal,
          onProgress: (progress) => send({ type: "progress", ...progress }),
        })
        send({ type: "result", result })
      } catch (error) {
        if (request.signal.aborted || (error instanceof Error && error.name === "AbortError")) return
        const message = error instanceof Error ? error.message : "挖掘没有完成。"
        send({ type: "error", message })
      } finally {
        active -= 1
        controller.close()
      }
    },
  })
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  })
}
