import assert from "node:assert/strict"
import { test } from "node:test"

import { computeGap } from "../src/gap.ts"
import type { CallEvent } from "../src/model.ts"
import type { QuotaSample } from "../src/quota.ts"

const NOW = 1_796_600_000_000
const HOUR = 3_600_000
const RESET = NOW + HOUR

function sample(
  at: number,
  usedCore: number,
  options: { graphql?: number; resetCore?: number; resetGraphql?: number; host?: string } = {},
): QuotaSample {
  return {
    at,
    usedCore,
    usedGraphql: options.graphql ?? 0,
    remainingCore: 5000 - usedCore,
    resetCore: options.resetCore ?? RESET,
    resetGraphql: options.resetGraphql ?? options.resetCore ?? RESET,
    host: options.host ?? "github.com",
  }
}

function call(at: number, command: string, session = "ses_a", root = "opencode:1", cwd = "/repo"): CallEvent {
  return { at, command, session, root, cwd, origin: command, version: 2 }
}

test("delta entre amostras vira consumo só no intervalo medido", () => {
  const from = NOW - HOUR + 10_000
  const to = NOW - 10_000
  const gap = computeGap([sample(from, 100), sample(to, 400)], [], NOW, HOUR)
  assert.equal(gap.from, from)
  assert.equal(gap.to, to)
  assert.equal(gap.usedCore, 300)
  assert.equal(gap.unattributedMax, 300)
  assert.equal(gap.perMinute, 5)
  assert.equal(gap.note, "")
})

test("comando fora do intervalo medido não abate o que não tem explicação", () => {
  const from = NOW - HOUR + 10_000
  const to = NOW - 10_000
  const events = [call(from - 5000, "pr create"), call(from + 1000, "pr create"), call(to + 5000, "pr create")]
  const gap = computeGap([sample(from, 0), sample(to, 10)], events, NOW, HOUR)
  // O comando depois da última amostra ainda não está no contador.
  assert.equal(gap.shimRest, 1)
  assert.equal(gap.unattributedMax, 9)
})

test("limite superior: comando registrado abate uma unidade por vez", () => {
  const events = [call(NOW - 1000, "pr create"), call(NOW - 900, "pr merge"), call(NOW - 800, "api repos/x")]
  const gap = computeGap([sample(NOW - HOUR + 1, 100), sample(NOW, 400)], events, NOW, HOUR)
  assert.equal(gap.shimRest, 3)
  assert.equal(gap.unattributedMax, 297)
})

test("reinício do REST zera a contagem anterior e marca o mínimo", () => {
  const gap = computeGap(
    [sample(NOW - HOUR + 1, 4900), sample(NOW - HOUR / 2, 4990), sample(NOW, 7, { resetCore: RESET + HOUR })],
    [],
    NOW,
    HOUR,
  )
  assert.equal(gap.resetSeen, true)
  assert.equal(gap.resetGap, true)
  // O consumo anterior ao reinício não é observável: 90 antes + 7 depois.
  assert.equal(gap.usedCore, 97)
  assert.match(gap.note, /reiniciou/)
})

test("reinício do GraphQL não contamina o REST", () => {
  const gap = computeGap(
    [
      sample(NOW - 1000, 10, { graphql: 500, resetGraphql: RESET }),
      sample(NOW, 20, { graphql: 5, resetGraphql: RESET + HOUR }),
    ],
    [],
    NOW,
    HOUR,
  )
  assert.equal(gap.usedCore, 10)
  assert.equal(gap.usedGraphql, 5)
  assert.equal(gap.resetSeen, true)
})

test("intervalo curto não arredonda a taxa para zero", () => {
  const gap = computeGap([sample(NOW - 30_000, 0), sample(NOW, 30)], [], NOW, HOUR)
  assert.equal(gap.usedCore, 30)
  assert.equal(gap.perMinute, 60)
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
  assert.equal(gap.unattributedMax, 0)
})

test("hosts diferentes avisam que os contadores não são comparáveis", () => {
  const gap = computeGap(
    [sample(NOW - 1000, 10, { host: "github.com" }), sample(NOW, 20, { host: "ghe.exemplo" })],
    [],
    NOW,
    HOUR,
  )
  assert.equal(gap.hostsMixed, true)
  assert.match(gap.note, /hosts diferentes/)
})

test("log truncado entra no aviso do relatório", () => {
  const gap = computeGap([sample(NOW - 1000, 10), sample(NOW, 20)], [], NOW, HOUR, {
    logsTruncated: true,
    logsError: "erro do log",
    historyError: "erro do histórico",
  })
  assert.equal(gap.logsTruncated, true)
  assert.match(gap.note, /cortado/)
  for (const aviso of ["cortado", "erro do log", "erro do histórico"]) {
    assert.equal(gap.note.split(aviso).length - 1, 1, `${aviso} repetido: ${gap.note}`)
  }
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
