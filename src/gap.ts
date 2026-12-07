/** Compara o consumo real da conta com o que o shim registrou: a diferença é quem não passa por aqui. */
import { costOf } from "./cost.ts"
import type { CallEvent } from "./model.ts"
import type { QuotaSample } from "./quota.ts"

export interface GapCaller {
  session: string
  root: string
  cwd: string
  calls: number
  rest: number
}

export interface Gap {
  windowMs: number
  samples: number
  /** Unidades REST consumidas pela conta na janela. */
  usedCore: number
  /** Unidades GraphQL consumidas pela conta na janela. */
  usedGraphql: number
  /** Chamadas REST que passaram pelo shim. Cada uma custa uma unidade ou mais. */
  shimRest: number
  /** Chamadas GraphQL que passaram pelo shim. */
  shimGraphql: number
  /** Unidades que nenhum comando registrado explica. */
  unattributed: number
  perMinute: number
  /** O contador zerou dentro da janela; o cálculo usa a última amostra. */
  resetSeen: boolean
  callers: GapCaller[]
  note: string
}

const MAX_CALLERS = 5

function sumOf(events: readonly CallEvent[], now: number, windowMs: number, cost: "rest" | "graphql"): number {
  const since = now - windowMs
  let total = 0
  for (const event of events) {
    if (event.at < since || event.at > now + 60_000) continue
    if (costOf(event.command) === cost) total += 1
  }
  return total
}

function callersOf(events: readonly CallEvent[], now: number, windowMs: number): GapCaller[] {
  const since = now - windowMs
  const map = new Map<string, GapCaller>()
  for (const event of events) {
    if (event.at < since || event.at > now + 60_000) continue
    const key = `${event.session}\t${event.root}\t${event.cwd}`
    const current = map.get(key)
    const rest = costOf(event.command) === "rest" ? 1 : 0
    if (current === undefined) {
      map.set(key, { session: event.session, root: event.root, cwd: event.cwd, calls: 1, rest })
      continue
    }
    current.calls += 1
    current.rest += rest
  }
  return [...map.values()].sort((a, b) => b.calls - a.calls).slice(0, MAX_CALLERS)
}

export function computeGap(
  samples: readonly QuotaSample[],
  events: readonly CallEvent[],
  now: number,
  windowMs: number,
): Gap {
  const empty: Gap = {
    windowMs,
    samples: 0,
    usedCore: 0,
    usedGraphql: 0,
    shimRest: sumOf(events, now, windowMs, "rest"),
    shimGraphql: sumOf(events, now, windowMs, "graphql"),
    unattributed: 0,
    perMinute: 0,
    resetSeen: false,
    callers: callersOf(events, now, windowMs),
    note: "sem amostras do /rate_limit nesta janela: rode `gh-spy sample` num timer",
  }

  const since = now - windowMs
  const inWindow = samples
    .filter((sample) => sample.at >= since && sample.at <= now + 60_000)
    .sort((a, b) => a.at - b.at)
  if (inWindow.length === 0) return empty

  const first = inWindow[0]
  const last = inWindow[inWindow.length - 1]
  if (first === undefined || last === undefined) return empty

  let resetSeen = false
  let usedCore = 0
  let usedGraphql = 0
  for (let index = 1; index < inWindow.length; index += 1) {
    const previous = inWindow[index - 1]
    const sample = inWindow[index]
    if (previous === undefined || sample === undefined) continue
    if (previous.resetAt !== sample.resetAt) {
      resetSeen = true
      usedCore += sample.usedCore
      usedGraphql += sample.usedGraphql
      continue
    }
    usedCore += Math.max(0, sample.usedCore - previous.usedCore)
    usedGraphql += Math.max(0, sample.usedGraphql - previous.usedGraphql)
  }
  if (inWindow.length === 1 && !resetSeen) {
    return {
      ...empty,
      samples: 1,
      callers: empty.callers,
      note: "uma amostra só: a diferença precisa de duas para aparecer",
    }
  }

  const unattributed = Math.max(0, usedCore - empty.shimRest)
  const minutes = Math.max(1, windowMs / 60_000)
  return {
    windowMs,
    samples: inWindow.length,
    usedCore,
    usedGraphql,
    shimRest: empty.shimRest,
    shimGraphql: empty.shimGraphql,
    unattributed,
    perMinute: Math.round((usedCore / minutes) * 10) / 10,
    resetSeen,
    callers: empty.callers,
    note: "",
  }
}
