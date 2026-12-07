/**
 * Compara o consumo real da conta com o que o shim registrou.
 *
 * Cada comando registrado custa uma unidade REST ou mais, então subtrair um por
 * comando dá um limite superior: `unattributedMax` é o máximo que pode ter
 * ficado sem explicação, não uma medida exata.
 */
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
  /** Primeira amostra usada, em ms. */
  from: number
  /** Última amostra usada, em ms. */
  to: number
  usedCore: number
  usedGraphql: number
  /** Chamadas REST registradas dentro de [from, to]. */
  shimRest: number
  /** Chamadas GraphQL registradas dentro de [from, to]. */
  shimGraphql: number
  /** Limite superior do consumo que nenhum comando registrado explica. */
  unattributedMax: number
  perMinute: number
  /** O contador zerou dentro da janela em algum recurso. */
  resetSeen: boolean
  /** O consumo anterior ao reinício não é contado: o total vira mínimo. */
  resetGap: boolean
  /** O log lido pode ter sido cortado e faltar comandos. */
  logsTruncated: boolean
  /** O histórico não pôde ser lido; o vazio abaixo não significa "sem consumo". */
  historyError: string
  /** Hosts diferentes nas amostras: os contadores não são comparáveis. */
  hostsMixed: boolean
  callers: GapCaller[]
  note: string
}

const MAX_CALLERS = 5
const FUTURE_SLACK = 60_000

function between(events: readonly CallEvent[], from: number, to: number, cost: "rest" | "graphql"): number {
  let total = 0
  for (const event of events) {
    // Fim estrito: comando depois da última amostra ainda não entrou no contador.
    if (event.at < from || event.at > to) continue
    if (costOf(event.command) === cost) total += 1
  }
  return total
}

function callersBetween(events: readonly CallEvent[], from: number, to: number): GapCaller[] {
  const map = new Map<string, GapCaller>()
  for (const event of events) {
    if (event.at < from || event.at > to) continue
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

interface Delta {
  used: number
  resetSeen: boolean
  resetGap: boolean
}

/** Soma o delta de um recurso respeitando o próprio reinício de janela. */
function deltaOf(
  samples: readonly QuotaSample[],
  usedOf: (sample: QuotaSample) => number,
  resetOf: (sample: QuotaSample) => number,
): Delta {
  let used = 0
  let resetSeen = false
  let resetGap = false
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1]
    const sample = samples[index]
    if (previous === undefined || sample === undefined) continue
    if (resetOf(previous) !== resetOf(sample)) {
      resetSeen = true
      resetGap = true
      used += usedOf(sample)
      continue
    }
    const step = usedOf(sample) - usedOf(previous)
    if (step < 0) {
      resetGap = true
      used += usedOf(sample)
      continue
    }
    used += step
  }
  return { used, resetSeen, resetGap }
}

export interface GapDiagnostics {
  logsTruncated?: boolean
  logsError?: string
  historyError?: string
}

export function computeGap(
  samples: readonly QuotaSample[],
  events: readonly CallEvent[],
  now: number,
  windowMs: number,
  diagnostics: GapDiagnostics = {},
): Gap {
  const logsTruncated = diagnostics.logsTruncated === true
  const logsError = diagnostics.logsError ?? ""
  const historyError = diagnostics.historyError ?? ""
  const notes: string[] = []
  if (logsTruncated) {
    notes.push("o log lido foi cortado: pode faltar comando e o 'sem explicação' ficar alto")
  }
  if (logsError !== "") {
    notes.push(logsError)
  }
  if (historyError !== "") {
    notes.push(historyError)
  }

  const empty: Gap = {
    windowMs,
    samples: 0,
    from: 0,
    to: 0,
    usedCore: 0,
    usedGraphql: 0,
    shimRest: 0,
    shimGraphql: 0,
    unattributedMax: 0,
    perMinute: 0,
    resetSeen: false,
    resetGap: false,
    logsTruncated,
    historyError,
    hostsMixed: false,
    callers: [],
    note: notes.length === 0 ? "sem amostras do /rate_limit nesta janela: rode `gh-spy sample` num timer" : notes.join("; "),
  }

  const since = now - windowMs
  const inWindow = samples
    .filter((sample) => sample.at >= since && sample.at <= now + FUTURE_SLACK)
    .sort((a, b) => a.at - b.at)
  const first = inWindow[0]
  const last = inWindow[inWindow.length - 1]
  if (first === undefined || last === undefined) return empty
  if (inWindow.length < 2) {
    return {
      ...empty,
      samples: 1,
      from: first.at,
      to: first.at,
      callers: callersBetween(events, first.at, first.at),
      note: [...notes, "uma amostra só: a diferença precisa de duas para aparecer"].join("; "),
    }
  }

  const core = deltaOf(inWindow, (sample) => sample.usedCore, (sample) => sample.resetCore)
  const graphql = deltaOf(inWindow, (sample) => sample.usedGraphql, (sample) => sample.resetGraphql)
  const hosts = new Set(inWindow.map((sample) => sample.host).filter((host) => host !== ""))
  const hostsMixed = hosts.size > 1
  const from = first.at
  const to = last.at
  const shimRest = between(events, from, to, "rest")
  const shimGraphql = between(events, from, to, "graphql")
  // Intervalo curto: sem o piso de um minuto, 30 s viraria 0 e a taxa sumiria.
  const minutes = Math.max((to - from) / 60_000, 1 / 60)

  if (core.resetGap || graphql.resetGap) {
    notes.push("o contador reiniciou na janela: o consumo anterior ao reinício não entra na soma")
  }
  if (hostsMixed) {
    notes.push("amostras de hosts diferentes: os contadores não são comparáveis")
    return {
      ...empty,
      samples: inWindow.length,
      from,
      to,
      shimRest,
      shimGraphql,
      logsTruncated,
      historyError,
      hostsMixed: true,
      callers: [],
      note: notes.join("; "),
    }
  }
  if (logsTruncated) {
    notes.push("o log lido foi cortado: pode faltar comando e o 'sem explicação' ficar alto")
  }
  if (logsError !== "") {
    notes.push(logsError)
  }
  if (historyError !== "") {
    notes.push(historyError)
  }

  return {
    windowMs,
    samples: inWindow.length,
    from,
    to,
    usedCore: core.used,
    usedGraphql: graphql.used,
    shimRest,
    shimGraphql,
    unattributedMax: Math.max(0, core.used - shimRest),
    perMinute: Math.round((core.used / minutes) * 10) / 10,
    resetSeen: core.resetSeen || graphql.resetSeen,
    resetGap: core.resetGap || graphql.resetGap,
    logsTruncated,
    historyError,
    hostsMixed,
    callers: callersBetween(events, from, to),
    note: notes.join("; "),
  }
}
