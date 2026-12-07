import assert from "node:assert/strict"
import { test } from "node:test"

import {
  type CallEvent,
  clock,
  describe,
  groupCalls,
  parseLine,
  programOf,
  relTime,
  timeline,
  windowLabel,
} from "../src/model.ts"

const NOW = new Date(2026, 11, 6, 12, 0, 0).getTime()

function event(overrides: Partial<CallEvent> = {}): CallEvent {
  return {
    at: NOW - 300_000,
    session: "ses_test_abc12345",
    root: "opencode:42",
    cwd: "/home/u/projects/projeto",
    command: "pr view",
    origin: "",
    version: 2,
    ...overrides,
  }
}

test("lê a linha do shim v2", () => {
  const parsed = parseLine("@1796000000\tses_abc\tclaude:42\t/home/u/app\tpr view", NOW)
  assert.equal(parsed?.at, 1_796_000_000_000)
  assert.equal(parsed?.session, "ses_abc")
  assert.equal(parsed?.root, "claude:42")
  assert.equal(parsed?.cwd, "/home/u/app")
  assert.equal(parsed?.command, "pr view")
  assert.equal(parsed?.version, 2)
})

test("lê a linha do shim v1, com cwd e programa", () => {
  const parsed = parseLine(
    "11:50:00\t pr view\tpid=82787 cwd=/home/u/projects/projeto claude --resume 20bf",
    NOW,
  )
  assert.equal(parsed?.command, "pr view")
  assert.equal(parsed?.cwd, "/home/u/projects/projeto")
  assert.equal(parsed?.root, "pid:82787")
  assert.equal(parsed?.version, 1)
  assert.equal(describe(parsed!).label, "projeto · claude")
})

test("v1 sem cwd cai no programa", () => {
  const parsed = parseLine("11:59:00\t help\tpid=1 /usr/bin/bash -c echo", NOW)
  assert.equal(parsed?.cwd, "")
  assert.equal(describe(parsed!).label, "bash (sem cwd)")
  assert.equal(programOf("pid=1 /usr/bin/bash -c echo"), "bash")
})

test("horário do v1 que está no futuro conta como ontem", () => {
  const parsed = parseLine("23:59:00\t api\tpid=1 cwd=/x claude", NOW)
  assert.equal(parsed?.at, NOW - 12 * 3_600_000 - 60_000)
})

test("agrupa por sessão e conta os últimos 10m", () => {
  const events = [
    event({ at: NOW - 60_000 }),
    event({ at: NOW - 120_000 }),
    event({ at: NOW - 20 * 60_000 }),
    event({
      at: NOW - 15 * 60_000,
      session: "",
      root: "pid:82787",
      cwd: "/home/u/projects/projeto",
      origin: "pid=82787 cwd=/home/u/projects/projeto claude --resume x",
      version: 1,
      command: "pr view",
    }),
  ]
  const groups = groupCalls(events, NOW, 3_600_000)
  assert.equal(groups.length, 2)
  const session = groups.find((group) => group.session !== "")
  assert.equal(session?.calls, 3)
  assert.equal(session?.last10, 2)
  assert.equal(session?.commands[0]?.name, "pr view")
  assert.equal(groups[0]?.calls, 3)
})

test("o pico por bucket aparece na linha do tempo", () => {
  const values = timeline(
    [
      event({ at: NOW - 55 * 60_000 }),
      event({ at: NOW - 5 * 60_000 }),
      event({ at: NOW - 4 * 60_000 }),
    ],
    NOW,
    3_600_000,
    12,
  )
  assert.equal(values.length, 12)
  assert.equal(values[1], 1)
  assert.equal(values[11], 2)
})

test("janela e recência em texto", () => {
  assert.equal(windowLabel(600_000), "10m")
  assert.equal(windowLabel(3_600_000), "1h")
  assert.equal(windowLabel(86_400_000), "24h")
  assert.equal(relTime(NOW - 30_000, NOW), "há 30s")
  assert.match(clock(NOW - 3_600_000, NOW), /^11:00/)
})
