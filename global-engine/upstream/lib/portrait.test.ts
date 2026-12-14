import assert from "node:assert/strict"
import test from "node:test"
import { companyPortrait } from "./portrait"

const now = new Date("2026-12-10T06:00:00Z")
const company = {
  country: "摩洛哥",
  industry: "水泥厂",
  address: "",
  sites: ["Tah, Tarfaya"],
  notes: ["逐家：未查到官网", "全球水泥与混凝土追踪：在产，水泥产能 3.1 Mtpa"],
  developments: [],
}

test("shows the known company overview even when no recent developments were recorded", () => {
  assert.equal(companyPortrait(company, now), "行业 水泥厂；地点 Tah, Tarfaya；全球水泥与混凝土追踪 在产，水泥产能 3.1 Mtpa\n近四年暂无已记录的关键动态。")
})

test("selects and orders recent key events, discarding duplicates and dates outside the window", () => {
  const developments = [
    { date: "2023-05", title: "收购磨站" },
    { date: "2022-12-09", title: "旧设备技改" },
    { date: "2024-07-01", title: "收购磨站。" },
    { date: "2025", title: "新厂投产" },
    { date: "2026-05-12", title: "扩建粉磨线" },
    { date: "2026-09-01", title: "参加论坛" },
    { date: "2025-02-30", title: "日期错误的投产" },
    { date: "2027", title: "未来的扩建" },
    { date: "", title: "未标日期的投资" },
  ].map(item => ({ ...item, publisher: "", url: "" }))
  const summary = companyPortrait({ ...company, developments }, now)
  assert.deepEqual(summary.split("\n").slice(1), ["近四年关键动态", "2026-05-12 扩建粉磨线", "2025 新厂投产", "2024-07-01 收购磨站。"])
})
