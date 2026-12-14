import assert from "node:assert/strict"
import test from "node:test"
import { deepSearchSlots } from "./deep"

test("covers every region before it repeats a later page", () => {
  const regions = ["São Paulo", "Minas Gerais", "Bahia", "Paraná", "Rio de Janeiro"]
  const slots = deepSearchSlots(regions, ["cement plant", "cimenterie"], 110, 120)
  assert.ok(slots.length >= 110)
  assert.ok(slots.length <= 120)
  const later = slots.findIndex((slot) => slot.offset > 0)
  const seen = new Set(slots.slice(0, later).map((slot) => slot.region))
  for (const region of regions) assert.ok(seen.has(region))
})

test("keeps searching past the first page when a country has few regions", () => {
  const slots = deepSearchSlots(["Casablanca-Settat"], ["cimenterie"], 110, 120)
  assert.ok(slots.length >= 110)
  assert.ok(slots.some((slot) => slot.offset > 0))
  assert.ok(slots.length <= 120)
})
