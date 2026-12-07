import assert from "node:assert/strict"
import { test } from "node:test"

import { createTestApp } from "tui"

import { createGhSpy } from "../src/app.ts"
import type { SpyData } from "../src/logs.ts"
import type { CallEvent } from "../src/model.ts"

const NOW = new Date(2026, 11, 6, 12, 0, 0).getTime()

function event(overrides: Partial<CallEvent> = {}): CallEvent {
  return {
    at: NOW - 120_000,
    session: "ses_test_abc12345",
    root: "opencode:85512",
    cwd: "/home/u/projects/projeto",
    command: "pr view",
    origin: "",
    version: 2,
    ...overrides,
  }
}

function data(...events: CallEvent[]): SpyData {
  return { events, sources: ["/home/u/.local/state/gh-spy/calls.tsv"], error: "", truncated: false }
}

function appWith(load: () => SpyData) {
  return createTestApp({
    ...createGhSpy({ load, now: () => NOW, refreshMs: 60_000, onQuit: () => {} }),
    columns: 110,
    rows: 24,
  })
}

test("mostra as origens e o total de chamadas", () => {
  const app = appWith(() =>
    data(
      event(),
      event({ at: NOW - 60_000 }),
      event({
        at: NOW - 900_000,
        session: "",
        root: "pid:82787",
        cwd: "/home/u/projects/org/projeto",
        origin: "pid=82787 cwd=/home/u/projects/org/projeto claude --resume 20bf",
        version: 1,
      }),
    ),
  )
  app.settle()
  const screen = app.screen().join("\n")
  assert.match(screen, /gh espião/)
  assert.match(screen, /3 chamadas · 2 origens/)
  assert.match(screen, /projeto/)
  assert.match(screen, /claude/)
})

test("enter abre a sessão com diretório e comandos", () => {
  const app = appWith(() => data(event(), event({ at: NOW - 60_000 })))
  app.settle()
  app.press("enter")
  app.settle()
  const screen = app.screen().join("\n")
  assert.match(screen, /ses_test_abc12345/)
  assert.match(screen, /\/home\/u\/projects\/projeto/)
  assert.match(screen, /chamadas recentes/)
})

test("as teclas 1-4 trocam a janela", () => {
  const app = appWith(() => data(event()))
  app.settle()
  assert.match(app.screen().join("\n"), /1h · 1 chamadas/)
  app.press("1")
  app.settle()
  assert.match(app.screen().join("\n"), /10m · 1 chamadas/)
})

test("o filtro reduz as origens", () => {
  const app = appWith(() =>
    data(
      event(),
      event({
        at: NOW - 600_000,
        session: "",
        root: "pid:9",
        cwd: "/home/u/projects/api",
        origin: "pid=9 cwd=/home/u/projects/api claude",
        version: 1,
      }),
    ),
  )
  app.settle()
  app.press("/")
  app.settle()
  app.type("api")
  app.settle()
  const screen = app.screen().join("\n")
  assert.match(screen, /api/)
  assert.doesNotMatch(screen, /projeto/)
})

test("sem log, explica como instalar", () => {
  const app = appWith(() => ({ events: [], sources: [], error: "", truncated: false }))
  app.settle()
  assert.match(app.screen().join("\n"), /Instale o shim/)
})

test("erro de leitura aparece na tela", () => {
  const app = appWith(() => ({ events: [], sources: [], error: "não consegui ler /x", truncated: false }))
  app.settle()
  assert.match(app.screen().join("\n"), /não consegui ler/)
})
