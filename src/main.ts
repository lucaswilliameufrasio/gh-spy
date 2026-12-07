#!/usr/bin/env node
import { runApp } from "tui"

import { createGhSpy } from "./app.ts"
import { defaultLogDir, readEvents } from "./logs.ts"
import { serveMcp } from "./mcp.ts"
import { probeQuota, readQuota, writeQuota } from "./quota.ts"
import { ghSpyTools } from "./tools.ts"

if (process.argv.includes("--version") || process.argv.includes("-v")) {
  console.log("gh-spy 0.1.0")
  process.exit(0)
}

if (process.argv[2] === "mcp") {
  serveMcp("gh-spy", "0.1.0", ghSpyTools(defaultLogDir()))
} else {
  const dir = defaultLogDir()

  function refreshQuota(force: boolean): void {
    if (!force && readQuota(dir, Date.now()) !== null) return
    void probeQuota().then((quota) => writeQuota(dir, quota))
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
