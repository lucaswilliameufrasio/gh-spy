import assert from "node:assert/strict"
import { existsSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import {
  appendQuotaHistory,
  parseQuotaHistory,
  parseRateLimit,
  readQuota,
  readQuotaHistory,
  readQuotaHistoryResult,
  rotateQuotaHistory,
  writeQuota,
} from "../src/quota.ts"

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

test("histórico ignora linha torta e lê as colunas novas", () => {
  const text = ["1\t10\t2\t4990\t99", "lixo", "2\tabc\t0\t0\t0", "3\t20\t4\t4980\t99000\t99001\tghe.x"].join("\n")
  const samples = parseQuotaHistory(text)
  assert.equal(samples.length, 2)
  assert.deepEqual(samples[0], {
    at: 1,
    usedCore: 10,
    usedGraphql: 2,
    remainingCore: 4990,
    resetCore: 99,
    resetGraphql: 99,
    host: "",
  })
  assert.equal(samples[1]?.resetGraphql, 99001)
  assert.equal(samples[1]?.host, "ghe.x")
})

test("append grava uma vez e ignora repetição idêntica", () => {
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

test("mudança só no GraphQL gera amostra nova", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-history-gql-"))
  const quota = parseRateLimit(SAMPLE, 10_000)
  assert.equal(appendQuotaHistory(dir, quota, 10_000), true)
  const moved = parseRateLimit(SAMPLE, 11_000)
  if (moved.graphql !== null) moved.graphql.used = 4200
  assert.equal(appendQuotaHistory(dir, moved, 11_000), true)
  assert.equal(readQuotaHistory(dir, 0).length, 2)
})

test("retenção rotaciona o histórico antigo sem reescrever linha", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-history-rotate-"))
  const quota = parseRateLimit(SAMPLE, 10_000)
  const week = 7 * 24 * 60 * 60 * 1000
  assert.equal(appendQuotaHistory(dir, quota, 10_000), true)
  const later = parseRateLimit(SAMPLE, 20_000)
  later.core.used = 3800
  assert.equal(appendQuotaHistory(dir, later, 10_000 + week + 1000), true)
  assert.equal(existsSync(join(dir, "quota.tsv.1")), true)
  // Leitura une o arquivo rotacionado e o atual; a retenção vale para a rotação.
  assert.equal(readQuotaHistory(dir, 0).length, 2)
})

test("leitura do histórico inclui o arquivo rotacionado", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-history-ro-"))
  const first = parseRateLimit(SAMPLE, 10_000)
  assert.equal(appendQuotaHistory(dir, first, 10_000), true)
  writeFileSync(join(dir, "quota.tsv.1"), "5\t50\t1\t4950\t50\t50\tgithub.com\n")
  const result = readQuotaHistoryResult(dir, 0)
  assert.equal(result.error, "")
  assert.deepEqual(result.samples.map((sample) => sample.at), [5, 10_000])
})

test("sem mudança, ainda grava uma amostra de tempos em tempos", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-history-heartbeat-"))
  assert.equal(appendQuotaHistory(dir, parseRateLimit(SAMPLE, 10_000), 10_000), true)
  assert.equal(appendQuotaHistory(dir, parseRateLimit(SAMPLE, 20_000), 20_000), false)
  assert.equal(appendQuotaHistory(dir, parseRateLimit(SAMPLE, 45_000), 45_000), true)
  assert.equal(readQuotaHistory(dir, 0).length, 2)
})

test("a amostra usa o instante da consulta, não o da gravação", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-history-query-at-"))
  assert.equal(appendQuotaHistory(dir, parseRateLimit(SAMPLE, 10_000), 50_000), true)
  assert.deepEqual(
    readQuotaHistory(dir, 0).map((sample) => sample.at),
    [10_000],
  )
})

test("resposta de consulta antiga gravada depois não infla o consumo", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-history-out-of-order-"))
  const newer = parseRateLimit(SAMPLE, 30_000)
  newer.core.used = 400
  assert.equal(appendQuotaHistory(dir, newer, 30_000), true)

  // Uma consulta iniciada antes terminou depois: gravá-la pareceria um reinício.
  const stale = parseRateLimit(SAMPLE, 20_000)
  stale.core.used = 300
  assert.equal(appendQuotaHistory(dir, stale, 40_000), false)

  const history = readQuotaHistory(dir, 0)
  assert.deepEqual(
    history.map((sample) => sample.at),
    [30_000],
  )
  assert.equal(history[0]?.usedCore, 400)
})

test("rotação espera o lock de outro processo e vence lock velho", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-history-lock-"))
  const now = Date.now()
  const old = now - 8 * 24 * 60 * 60 * 1000
  writeFileSync(join(dir, "quota.tsv"), `${old}\t10\t0\t4990\t1\t1\tgithub.com\n`)
  const lock = join(dir, "quota.tsv.lock")

  writeFileSync(lock, "x")
  assert.equal(rotateQuotaHistory(dir, now), false)

  utimesSync(lock, new Date(now - 120_000), new Date(now - 120_000))
  assert.equal(rotateQuotaHistory(dir, now), true)
  assert.equal(existsSync(join(dir, "quota.tsv.1")), true)
})

test("append não grava amostra com erro", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-history-erro-"))
  const quota = parseRateLimit("{", 10_000)
  assert.equal(appendQuotaHistory(dir, quota, 10_000), false)
  assert.equal(readQuotaHistory(dir, 0).length, 0)
})
