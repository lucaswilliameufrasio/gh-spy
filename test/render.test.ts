import assert from "node:assert/strict"
import { test } from "node:test"

import { computeGap } from "../src/gap.ts"
import type { QuotaSample } from "../src/quota.ts"
import { renderGap } from "../src/render.ts"

const NOW = 1_796_600_000_000
const HOUR = 3_600_000

function sample(at: number, usedCore: number, host = "github.com"): QuotaSample {
  return {
    at,
    usedCore,
    usedGraphql: 0,
    remainingCore: 5000 - usedCore,
    resetCore: NOW + HOUR,
    resetGraphql: NOW + HOUR,
    host,
  }
}

test("uma amostra só mostra o diagnóstico e omite consumo e atribuição", () => {
  const gap = computeGap([sample(NOW, 400)], [], NOW, HOUR)
  const out = renderGap(gap, NOW)
  assert.match(out, /uma amostra só/)
  assert.doesNotMatch(out, /conta:/)
  assert.doesNotMatch(out, /shim:/)
  assert.doesNotMatch(out, /sem explicação/)
})

test("hosts diferentes não imprimem consumo comparável", () => {
  const gap = computeGap([sample(NOW - 1000, 10), sample(NOW, 20, "ghe.exemplo")], [], NOW, HOUR)
  const out = renderGap(gap, NOW)
  assert.match(out, /hosts diferentes/)
  assert.doesNotMatch(out, /conta:/)
  assert.doesNotMatch(out, /sem explicação/)
})

test("duas amostras do mesmo host imprimem o consumo medido", () => {
  const gap = computeGap([sample(NOW - HOUR + 1, 100), sample(NOW, 400)], [], NOW, HOUR)
  const out = renderGap(gap, NOW)
  assert.match(out, /conta: 300 REST \(5\/min\)/)
  assert.match(out, /300 REST \(100%\) sem explicação/)
})
