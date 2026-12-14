import assert from "node:assert/strict"
import test from "node:test"
import type { Draft } from "../merge"
import { runDiscoveryRounds, takeNew } from "./rounds"

function draft(name: string): Draft {
  return { name, address: "", website: "", phones: [], emails: [], contacts: [], developments: [], sources: [], sites: [], notes: [] }
}

test("skips a company the previous round already kept", () => {
  const seen = new Set<string>()
  const first = takeNew(seen, [draft("Votorantim")], (item) => item.name)
  const second = takeNew(seen, [draft("Votorantim"), draft("Cimento Apodi")], (item) => item.name)
  assert.deepEqual(first.map((item) => item.name), ["Votorantim"])
  assert.deepEqual(second.map((item) => item.name), ["Cimento Apodi"])
})

test("keeps running the flow while each round still finds a new company", async () => {
  const pages = [["Votorantim"], ["Cimento Apodi"], ["CSN Cimentos"], []]
  let calls = 0
  const result = await runDiscoveryRounds({
    limit: 50,
    maxSweeps: 6,
    first: async () => [draft(pages[0][0])],
    next: async () => {
      calls += 1
      return (pages[calls] || []).map(draft)
    },
    keyOf: (item) => item.name,
  })
  assert.deepEqual(
    result.drafts.map((item) => item.name),
    ["Votorantim", "Cimento Apodi", "CSN Cimentos"],
  )
  assert.equal(result.reason, "dry")
  assert.equal(result.sweeps, 4)
})

test("stops when the selected size is full", async () => {
  let nextCalls = 0
  const result = await runDiscoveryRounds({
    limit: 2,
    maxSweeps: 6,
    first: async () => [draft("第一家"), draft("第二家"), draft("第三家")],
    next: async () => {
      nextCalls += 1
      return [draft("不该再查")]
    },
    keyOf: (item) => item.name,
  })
  assert.equal(result.drafts.length, 3)
  assert.equal(result.reason, "limit")
  assert.equal(nextCalls, 0)
})
