#!/usr/bin/env node
import { runApp } from "tui"

import { createGhSpy } from "./app.ts"
import { computeGap, type Gap } from "./gap.ts"
import { defaultLogDir, readEvents } from "./logs.ts"
import { serveMcp } from "./mcp.ts"
import { appendQuotaHistory, probeQuota, readQuota, readQuotaHistory, writeQuota } from "./quota.ts"
import { ghSpyTools } from "./tools.ts"

function minutesArg(): number {
  const raw = process.argv.find((arg) => arg.startsWith("--minutes="))
  if (raw === undefined) return 60
  const value = Number(raw.slice("--minutes=".length))
  if (!Number.isFinite(value) || value < 1 || value > 24 * 60) return 60
  return Math.round(value)
}

function renderGap(gap: Gap, now: number): string {
  const window = `${Math.round(gap.windowMs / 60_000)}min`
  if (gap.note !== "") {
    return `gh-spy gap ${window}: ${gap.note}`
  }
  const share = gap.usedCore === 0 ? 0 : Math.round((gap.unattributed / gap.usedCore) * 100)
  const lines = [
    `gh-spy gap ${window} · ${gap.samples} amostra(s)${gap.resetSeen ? " · contador zerou na janela" : ""}`,
    `conta: ${gap.usedCore} REST (${gap.perMinute}/min) · ${gap.usedGraphql} GraphQL`,
    `shim:  ${gap.shimRest} REST · ${gap.shimGraphql} GraphQL`,
    `sem explicação: ${gap.unattributed} REST (${share}%) — nenhum comando registrado cobre isso`,
  ]
  if (gap.callers.length > 0) {
    lines.push("quem passou pelo shim:")
    for (const caller of gap.callers) {
      const who = caller.session === "" ? caller.root : caller.session
      lines.push(`  ${caller.calls} chamada(s) · ${caller.rest} REST · ${who} · ${caller.cwd}`)
    }
  }
  lines.push(`medido em ${new Date(now).toISOString()}`)
  return lines.join("\n")
}

if (process.argv.includes("--version") || process.argv.includes("-v")) {
  console.log("gh-spy 0.1.0")
  process.exit(0)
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
    writeQuota(dir, quota)
    appendQuotaHistory(dir, quota)
    const now = Date.now()
    const windowMs = minutesArg() * 60_000
    const events = readEvents(dir, now)
    const gap = computeGap(readQuotaHistory(dir, now - windowMs), events.events, now, windowMs)
    console.log(renderGap(gap, now))
    if (events.error !== "") console.error(`gh-spy gap: ${events.error}`)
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
