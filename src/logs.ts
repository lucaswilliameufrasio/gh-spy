import { readFileSync } from "node:fs"
import { join } from "node:path"

import { type CallEvent, parseLog } from "./model.ts"
import type { Quota } from "./quota.ts"

const TAIL_BYTES = 2_000_000

export interface SpyData {
  events: CallEvent[]
  sources: string[]
  error: string
  /** Algum log foi lido só pelo fim: pode faltar chamada antiga. */
  truncated: boolean
  quota?: Quota | null
}

export function defaultLogDir(): string {
  const base = process.env.XDG_STATE_HOME ?? join(process.env.HOME ?? "", ".local", "state")
  return process.env.GH_SPY_DIR ?? join(base, "gh-spy")
}

/** Lê os dois formatos: `calls.tsv` (shim v2) e `calls.log` (shim v1, do Claude). */
export function readEvents(dir: string, now: number): SpyData {
  const events: CallEvent[] = []
  const sources: string[] = []
  let truncated = false

  for (const name of ["calls.tsv", "calls.log"]) {
    const path = join(dir, name)
    let text: string
    try {
      text = readFileSync(path, "utf8")
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") continue
      return { events, sources, error: `não consegui ler ${path}: ${(error as Error).message}`, truncated }
    }
    const tail = text.length > TAIL_BYTES ? text.slice(text.length - TAIL_BYTES) : text
    const body = tail === text ? tail : tail.slice(tail.indexOf("\n") + 1)
    if (tail !== text) truncated = true
    events.push(...parseLog(body, now))
    sources.push(path)
  }

  return { events, sources, error: "", truncated }
}
