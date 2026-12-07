import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { canSpend, counterKey, limitsPath, readLimits, resolveLimit } from "../src/budget.ts"

const NOW = 1_796_000_000_000

function config(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-limits-"))
  const path = join(dir, "limites.tsv")
  writeFileSync(path, text)
  return path
}

function counter(dir: string, who: string, minutes: number, used: number, now: number): void {
  const windowMs = minutes * 60_000
  const start = Math.floor(now / windowMs) * windowMs
  const file = join(dir, "budget", `${Math.floor(start / 1000)}-${minutes}-${counterKey(who)}.count`)
  mkdirSync(join(dir, "budget"), { recursive: true })
  writeFileSync(file, String(used))
}

test("lê limites e respeita a precedência sessão → padrão", () => {
  const path = config("global\t10\t60\npadrao\t3\t60\nses_a\t7\t60\n")
  const limits = readLimits(path)
  assert.equal(limits.global?.calls, 10)
  assert.equal(resolveLimit(limits, "ses_a")?.calls, 7)
  assert.equal(resolveLimit(limits, "ses_b")?.calls, 3)
  assert.equal(limitsPath().endsWith("limites.tsv"), true)
})

test("sem arquivo, não há limite", () => {
  const limits = readLimits("/caminho/que/nao/existe")
  assert.equal(limits.padrao, null)
  assert.equal(limits.global, null)
})

test("permite, nega pela sessão e nega pelo global", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-budget-"))
  const limits = readLimits(config("global\t5\t60\npadrao\t2\t60\n"))
  assert.equal(canSpend(dir, limits, "ses_a", 1, NOW).allowed, true)

  counter(dir, "ses_a", 60, 2, NOW)
  const own = canSpend(dir, limits, "ses_a", 1, NOW)
  assert.equal(own.allowed, false)
  assert.equal(own.reason, "sessão")
  assert.equal(own.own?.remaining, 0)

  counter(dir, "global", 60, 5, NOW)
  const global = canSpend(dir, limits, "ses_b", 1, NOW)
  assert.equal(global.allowed, false)
  assert.equal(global.reason, "global")
})

test("conta pelo arquivo da janela certa", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-budget-"))
  const limits = readLimits(config("padrao\t10\t60\n"))
  counter(dir, "ses_a", 60, 4, NOW - 60 * 60_000)
  const check = canSpend(dir, limits, "ses_a", 1, NOW)
  assert.equal(check.own?.used, 0)
  assert.equal(check.own?.limit, 10)
})

test("orçamento por custo separa REST de GraphQL", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-spy-budget-"))
  const limits = readLimits(config("global\t10\t60\npadrao\t10\t60\nrest\t1\t60\ngraphql\t2\t60\n"))
  counter(dir, "rest", 60, 1, NOW)
  const rest = canSpend(dir, limits, "ses_a", 1, NOW, "", "rest")
  assert.equal(rest.allowed, false)
  assert.equal(rest.reason, "rest")
  assert.equal(rest.kindUsage?.remaining, 0)
  const gql = canSpend(dir, limits, "ses_a", 1, NOW, "", "graphql")
  assert.equal(gql.allowed, true)
  assert.equal(gql.kindUsage?.limit, 2)
})
