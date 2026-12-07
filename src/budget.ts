/** Orçamento do shim, em modo consulta: lê os mesmos arquivos sem consumir nada. */
import { readFileSync } from "node:fs"
import { join } from "node:path"

import type { Cost } from "./cost.ts"

export interface Limit {
  calls: number
  minutes: number
}

export interface Limits {
  global: Limit | null
  padrao: Limit | null
  rest: Limit | null
  graphql: Limit | null
  keys: Map<string, Limit>
}

export function limitsPath(): string {
  return process.env.GH_SPY_LIMITS ?? join(process.env.HOME ?? "", ".config", "gh-spy", "limites.tsv")
}

function parseLimit(calls: string | undefined, minutes: string | undefined): Limit | null {
  const value = Number(calls)
  const span = Number(minutes)
  if (!Number.isFinite(value) || value <= 0) return null
  return { calls: Math.floor(value), minutes: Number.isFinite(span) && span > 0 ? Math.floor(span) : 60 }
}

export function readLimits(path = limitsPath()): Limits {
  const limits: Limits = { global: null, padrao: null, rest: null, graphql: null, keys: new Map() }
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return limits
  }
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (trimmed === "" || trimmed.startsWith("#")) continue
    const [key, calls, minutes] = trimmed.split("\t")
    if (key === undefined || key === "") continue
    const limit = parseLimit(calls, minutes)
    if (limit === null) continue
    if (key === "global") limits.global = limit
    else if (key === "padrao") limits.padrao = limit
    else if (key === "rest") limits.rest = limit
    else if (key === "graphql") limits.graphql = limit
    else limits.keys.set(key, limit)
  }
  return limits
}

export function resolveLimit(limits: Limits, who: string, root = ""): Limit | null {
  return limits.keys.get(who) ?? (root === "" ? undefined : limits.keys.get(root)) ?? limits.padrao
}

/** Mesma sanitização do shim, para achar o contador certo. */
export function counterKey(who: string): string {
  const key = who.replace(/[^A-Za-z0-9_.:-]/g, "_")
  return key === "" ? "shell" : key
}

export interface Usage {
  limit: number
  minutes: number
  used: number
  remaining: number
  resetAt: number
}

export function usedIn(dir: string, key: string, limit: Limit, now: number): Usage {
  const windowMs = limit.minutes * 60_000
  const start = Math.floor(now / windowMs) * windowMs
  const resetAt = start + windowMs
  const fileStart = Math.floor(start / 1000)
  const file = join(dir, "budget", `${fileStart}-${limit.minutes}-${key}.count`)
  let used = 0
  try {
    const parsed = Number(readFileSync(file, "utf8").trim())
    if (Number.isFinite(parsed) && parsed > 0) used = Math.floor(parsed)
  } catch {
    used = 0
  }
  return {
    limit: limit.calls,
    minutes: limit.minutes,
    used,
    remaining: Math.max(0, limit.calls - used),
    resetAt,
  }
}

export interface BudgetCheck {
  allowed: boolean
  who: string
  own: Usage | null
  global: Usage | null
  kind: Cost
  kindUsage: Usage | null
  reason: string
}

export function canSpend(
  dir: string,
  limits: Limits,
  who: string,
  calls: number,
  now: number,
  root = "",
  kind: Cost = "other",
): BudgetCheck {
  const ownLimit = resolveLimit(limits, who, root)
  const own = ownLimit === null ? null : usedIn(dir, counterKey(who), ownLimit, now)
  const global = limits.global === null ? null : usedIn(dir, "global", limits.global, now)
  const kindLimit = kind === "rest" ? limits.rest : kind === "graphql" ? limits.graphql : null
  const kindUsage = kindLimit === null ? null : usedIn(dir, kind, kindLimit, now)

  let reason = ""
  if (global !== null && global.remaining < calls) reason = "global"
  else if (own !== null && own.remaining < calls) reason = "sessão"
  else if (kindUsage !== null && kindUsage.remaining < calls) reason = kind

  return { allowed: reason === "", who, own, global, kind, kindUsage, reason }
}
