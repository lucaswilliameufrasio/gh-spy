import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { parseRateLimit, readQuota, writeQuota } from "../src/quota.ts"

const SAMPLE = JSON.stringify({
  resources: {
    core: { limit: 5000, remaining: 1234, used: 3766, reset: 1796560800 },
    graphql: { limit: 5000, remaining: 900, used: 4100, reset: 1796560800 },
  },
  rate: { limit: 5000, remaining: 1234, used: 3766, reset: 1796560800 },
})

test("lê core e graphql da resposta", () => {
  const quota = parseRateLimit(SAMPLE, 1_000)
  assert.equal(quota.error, "")
  assert.equal(quota.core.remaining, 1234)
  assert.equal(quota.core.resetAt, 1_796_560_800_000)
  assert.equal(quota.graphql?.remaining, 900)
})

test("resposta inválida vira erro, não exceção", () => {
  assert.match(parseRateLimit("{", 1).error, /JSON/)
  assert.match(parseRateLimit('{"resources":{}}', 1).error, /resources\.core/)
})

test("cache respeita o TTL e sobrevive a arquivo ruim", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-quota-"))
  const quota = parseRateLimit(SAMPLE, 10_000)
  writeQuota(dir, quota)
  assert.equal(readQuota(dir, 20_000)?.core.remaining, 1234)
  assert.equal(readQuota(dir, 10_000 + 6 * 60_000), null)
  assert.equal(readQuota(join(dir, "nao-existe"), 1), null)
})
