import assert from "node:assert/strict"
import { test } from "node:test"

import { computeGap } from "../src/gap.ts"
import type { CallEvent } from "../src/model.ts"
import type { QuotaSample } from "../src/quota.ts"

const NOW = 1_796_600_000_000
const HOUR = 3_600_000

function sample(at: number, usedCore: number, usedGraphql = 0, resetAt = NOW + HOUR): QuotaSample {
  return { at, usedCore, usedGraphql, remainingCore: 5000 - usedCore, resetAt }
}

function call(at: number, command: string, session = "ses_a", root = "opencode:1", cwd = "/repo"): CallEvent {
  return { at, command, session, root, cwd, origin: command, version: 2 }
}

test("diferença entre amostras da conta vira consumo da janela", () => {
  const gap = computeGap([sample(NOW - HOUR + 1, 100), sample(NOW, 400)], [], NOW, HOUR)
  assert.equal(gap.usedCore, 300)
  assert.equal(gap.shimRest, 0)
  assert.equal(gap.unattributed, 300)
  assert.equal(gap.perMinute, 5)
  assert.equal(gap.note, "")
})

test("cada chamada registrada abate uma unidade do que não tem explicação", () => {
  const events = [call(NOW - 1000, "pr create"), call(NOW - 900, "pr merge"), call(NOW - 800, "api repos/x")]
  const gap = computeGap([sample(NOW - HOUR + 1, 100), sample(NOW, 400)], events, NOW, HOUR)
  assert.equal(gap.shimRest, 3)
  assert.equal(gap.unattributed, 297)
})

test("contador reiniciado na janela usa a última amostra em vez de somar negativo", () => {
  const gap = computeGap(
    [sample(NOW - HOUR + 1, 4900), sample(NOW - HOUR / 2, 4990), sample(NOW, 7, 0, NOW + HOUR)],
    [],
    NOW,
    HOUR,
  )
  assert.equal(gap.resetSeen, true)
  assert.equal(gap.usedCore, 7)
  assert.equal(gap.unattributed, 7)
})

test("uma amostra só não inventa consumo", () => {
  const gap = computeGap([sample(NOW, 400)], [call(NOW - 1000, "pr view")], NOW, HOUR)
  assert.equal(gap.usedCore, 0)
  assert.equal(gap.samples, 1)
  assert.match(gap.note, /uma amostra só/)
})

test("sem amostra aponta como remediar", () => {
  const gap = computeGap([], [], NOW, HOUR)
  assert.match(gap.note, /gh-spy sample/)
  assert.equal(gap.unattributed, 0)
})

test("lista no máximo cinco chamadores, do que mais chamou para o que menos chamou", () => {
  const events: CallEvent[] = []
  for (let index = 0; index < 7; index += 1) {
    for (let callIndex = 0; callIndex <= index; callIndex += 1) {
      events.push(call(NOW - 1000, "pr view", `ses_${index}`, `opencode:${index}`, `/repo/${index}`))
    }
  }
  const gap = computeGap([sample(NOW - HOUR + 1, 0), sample(NOW, 100)], events, NOW, HOUR)
  assert.equal(gap.callers.length, 5)
  assert.equal(gap.callers[0]?.session, "ses_6")
  assert.equal(gap.callers[0]?.calls, 7)
})

test("comando fora da janela não entra na conta do shim", () => {
  const events = [call(NOW - HOUR - 60_000, "pr create"), call(NOW - 60_000, "pr create")]
  const gap = computeGap([sample(NOW - HOUR + 1, 0), sample(NOW, 10)], events, NOW, HOUR)
  assert.equal(gap.shimRest, 1)
  assert.equal(gap.unattributed, 9)
})
