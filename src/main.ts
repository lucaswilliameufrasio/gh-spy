#!/usr/bin/env node
import { runApp } from "tui"

import { createGhSpy } from "./app.ts"
import { computeGap } from "./gap.ts"
import { defaultLogDir, readEvents } from "./logs.ts"
import { serveMcp } from "./mcp.ts"
import { appendQuotaHistory, probeQuota, readQuota, readQuotaHistoryResult, writeQuota } from "./quota.ts"
import { renderGap } from "./render.ts"
import { ghSpyTools } from "./tools.ts"

import { VERSION } from "./version.ts"

const HELP = `gh-spy — quem gasta a cota do gh

uso:
  gh-spy                    abre o painel
  gh-spy sample             lê a cota do GitHub e grava a amostra
  gh-spy gap [--minutes=N]  consumo sem explicação (padrão 60)
  gh-spy mcp                servidor MCP (stdio, somente leitura)
  gh-spy --version          mostra a versão
  gh-spy --help             mostra esta ajuda`

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(HELP)
  process.exit(0)
}

if (process.argv.includes("--version") || process.argv.includes("-v")) {
  console.log(`gh-spy ${VERSION}`)
  process.exit(0)
}

function minutesArg(): number {
  const raw = process.argv.find((arg) => arg.startsWith("--minutes="))
  if (raw === undefined) return 60
  const value = Number(raw.slice("--minutes=".length))
  if (!Number.isFinite(value) || value < 1 || value > 24 * 60) return 60
  return Math.round(value)
}

if (process.argv[2] === "mcp") {
  serveMcp("gh-spy", "0.1.0", ghSpyTools(defaultLogDir()))
} else if (process.argv[2] === "sample") {
  const dir = defaultLogDir()
  void probeQuota().then((quota) => {
    writeQuota(dir, quota)
    if (quota.error !== "") {
      console.error(`gh-spy sample: ${quota.error}`)
      process.exitCode = 1
      return
    }
    const written = appendQuotaHistory(dir, quota)
    console.log(
      `gh-spy sample: core ${quota.core.used}/${quota.core.limit} usado, faltam ${quota.core.remaining}` +
        (written ? "" : " (sem mudança)"),
    )
  })
} else if (process.argv[2] === "gap") {
  const dir = defaultLogDir()
  void probeQuota().then((quota) => {
    const windowMs = minutesArg() * 60_000
    const now = Date.now()
    if (quota.error !== "") {
      console.error(`gh-spy gap: consulta atual falhou (${quota.error}); o relatório abaixo é do histórico`)
      process.exitCode = 1
    } else {
      writeQuota(dir, quota)
      appendQuotaHistory(dir, quota)
    }
    const events = readEvents(dir, now)
    const history = readQuotaHistoryResult(dir, now - windowMs)
    const gap = computeGap(history.samples, events.events, now, windowMs, {
      logsTruncated: events.truncated,
      logsError: events.error,
      historyError: history.error,
    })
    console.log(renderGap(gap, now))
    if (events.error !== "" || history.error !== "") {
      if (events.error !== "") console.error(`gh-spy gap: ${events.error}`)
      process.exitCode = 1
    }
  })
} else {
  const dir = defaultLogDir()

  function refreshQuota(force: boolean): void {
    if (!force && readQuota(dir, Date.now()) !== null) return
    void probeQuota().then((quota) => {
      writeQuota(dir, quota)
      appendQuotaHistory(dir, quota)
    })
  }

  refreshQuota(false)

  runApp(
    createGhSpy({
      load: () => ({ ...readEvents(dir, Date.now()), quota: readQuota(dir, Date.now()) }),
      refreshMs: 2000,
      onRefreshQuota: () => refreshQuota(true),
    }),
  )
}
