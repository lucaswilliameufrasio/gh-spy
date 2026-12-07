import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { appendQuotaHistory, parseQuotaHistory, parseRateLimit, readQuota, readQuotaHistory, writeQuota } from "../src/quota.ts"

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

test("histórico ignora linha torta e lê as cinco colunas", () => {
  const text = ["1\t10\t2\t4990\t99", "lixo", "2\tabc\t0\t0\t0", "3\t20\t4\t4980\t99000"].join("\n")
  const samples = parseQuotaHistory(text)
  assert.equal(samples.length, 2)
  assert.deepEqual(samples[1], { at: 3, usedCore: 20, usedGraphql: 4, remainingCore: 4980, resetAt: 99000 })
})

test("append grava uma vez e ignora repetição sem mudança em dez segundos", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-history-"))
  const quota = parseRateLimit(SAMPLE, 10_000)
  assert.equal(appendQuotaHistory(dir, quota, 10_000), true)
  assert.equal(appendQuotaHistory(dir, quota, 11_000), false)
  assert.equal(readQuotaHistory(dir, 0).length, 1)

  const moved = parseRateLimit(SAMPLE, 20_000)
  moved.core.used = 3800
  assert.equal(appendQuotaHistory(dir, moved, 20_000), true)
  assert.equal(readQuotaHistory(dir, 0)[1]?.usedCore, 3800)
})

test("append não grava amostra com erro", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-history-erro-"))
  const quota = parseRateLimit("{", 10_000)
  assert.equal(appendQuotaHistory(dir, quota, 10_000), false)
  assert.equal(readQuotaHistory(dir, 0).length, 0)
})
