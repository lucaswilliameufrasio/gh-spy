/** Lê as linhas do log do espião e agrupa as chamadas por sessão de agente. */
import { type Cost, costOf } from "./cost.ts"

export interface CallEvent {
  /** Instante da chamada, em ms. */
  at: number
  /** Sessão do agente, quando o shim v2 consegue ler `OPENCODE_SESSION_ID`. */
  session: string
  /** Processo que originou: `claude:82787`, `opencode:85512` ou `pid:123`. */
  root: string
  cwd: string
  /** `pr view`, `api graphql`, `help`… */
  command: string
  /** A linha crua de origem, para o detalhe. */
  origin: string
  version: 1 | 2
}

export interface CallGroup {
  key: string
  label: string
  session: string
  root: string
  cwd: string
  calls: number
  last10: number
  firstAt: number
  lastAt: number
  commands: Array<{ name: string; count: number; cost: Cost }>
  costs: Record<Cost, number>
  recent: CallEvent[]
}

const TEN_MINUTES = 10 * 60_000
const DAY = 24 * 60 * 60_000

function baseName(path: string): string {
  const parts = path.split("/").filter((part) => part !== "")
  return parts[parts.length - 1] ?? ""
}

export function repoName(cwd: string): string {
  return baseName(cwd) || "?"
}

export function shortSession(session: string): string {
  if (session.length <= 12) return session
  return `…${session.slice(-8)}`
}

/** O programa que chamou, a partir da linha de origem do shim v1. */
export function programOf(origin: string): string {
  const cleaned = origin
    .replace(/pid=\d+\s*/g, "")
    .replace(/cwd=\S+\s*/g, "")
    .trim()
  const first = cleaned.split(" ")[0] ?? ""
  return baseName(first)
}

function timeOfDay(at: number): number {
  const date = new Date(at)
  return (
    date.getHours() * 3_600_000 + date.getMinutes() * 60_000 + date.getSeconds() * 1_000
  )
}

/** Converte `HH:MM:SS` do shim v1 em instante, assumindo hoje e recuando um dia se preciso. */
function parseClock(value: string, now: number): number | null {
  const match = /^(\d{2}):(\d{2}):(\d{2})$/.exec(value.trim())
  if (!match) return null
  const today = new Date(now)
  today.setHours(Number(match[1]), Number(match[2]), Number(match[3]), 0)
  let at = today.getTime()
  if (at > now + 60_000) at -= DAY
  return at
}

/** Uma linha do log, nos dois formatos: v1 (`HH:MM:SS\tcmd\torigem`) e v2 (`@ts\tsessão\t…`). */
export function parseLine(line: string, now: number): CallEvent | null {
  const trimmed = line.replace(/\r$/, "")
  if (trimmed.trim() === "") return null

  if (trimmed.startsWith("@")) {
    const parts = trimmed.slice(1).split("\t")
    if (parts.length < 4) return null
    const seconds = Number(parts[0])
    if (!Number.isFinite(seconds) || seconds <= 0) return null
    return {
      at: seconds * 1000,
      session: parts[1] ?? "",
      root: parts[2] ?? "",
      cwd: parts[3] ?? "",
      command: (parts[4] ?? "").trim(),
      origin: `${parts[2] ?? ""} ${parts[3] ?? ""}`.trim(),
      version: 2,
    }
  }

  const parts = trimmed.split("\t")
  if (parts.length < 3) return null
  const at = parseClock(parts[0] ?? "", now)
  if (at === null) return null
  const origin = parts.slice(2).join("\t")
  const pid = /pid=(\d+)/.exec(origin)?.[1] ?? ""
  const cwd = /cwd=(\S+)/.exec(origin)?.[1] ?? ""
  return {
    at,
    session: "",
    root: pid === "" ? "" : `pid:${pid}`,
    cwd,
    command: (parts[1] ?? "").trim(),
    origin,
    version: 1,
  }
}

export function parseLog(text: string, now: number): CallEvent[] {
  const events: CallEvent[] = []
  for (const line of text.split("\n")) {
    const event = parseLine(line, now)
    if (event !== null) events.push(event)
  }
  return events
}

export function describe(event: CallEvent): { key: string; label: string } {
  if (event.session !== "") {
    return { key: `s:${event.session}`, label: `${repoName(event.cwd)} · ${shortSession(event.session)}` }
  }
  const program = event.root.startsWith("pid:") ? programOf(event.origin) : (event.root.split(":")[0] ?? "")
  if (event.cwd !== "") {
    return { key: `c:${event.cwd}|${program}`, label: `${repoName(event.cwd)} · ${program || "?"}` }
  }
  return { key: `p:${program || "?"}`, label: `${program || "?"} (sem cwd)` }
}

export function groupCalls(events: readonly CallEvent[], now: number, windowMs: number): CallGroup[] {
  const since = now - windowMs
  const groups = new Map<string, CallGroup>()

  for (const event of events) {
    if (event.at < since || event.at > now + 60_000) continue
    const { key, label } = describe(event)
    let group = groups.get(key)
    if (group === undefined) {
      group = {
        key,
        label,
        session: event.session,
        root: event.root,
        cwd: event.cwd,
        calls: 0,
        last10: 0,
        firstAt: event.at,
        lastAt: event.at,
        commands: [],
        costs: { rest: 0, graphql: 0, other: 0 },
        recent: [],
      }
      groups.set(key, group)
    }
    group.calls++
    const cost = costOf(event.command)
    group.costs[cost]++
    if (event.at >= now - TEN_MINUTES) group.last10++
    if (event.at < group.firstAt) group.firstAt = event.at
    if (event.at > group.lastAt) group.lastAt = event.at
    if (event.session !== "") group.session = event.session
    if (event.cwd !== "") group.cwd = event.cwd
    const existing = group.commands.find((command) => command.name === event.command)
    if (existing === undefined) group.commands.push({ name: event.command || "(vazio)", count: 1, cost })
    else existing.count++
    group.recent.push(event)
  }

  const list = [...groups.values()]
  for (const group of list) {
    group.commands.sort((left, right) => right.count - left.count || (left.name < right.name ? -1 : 1))
    group.commands = group.commands.slice(0, 6)
    group.recent.sort((left, right) => right.at - left.at)
    group.recent = group.recent.slice(0, 12)
  }
  return list.sort((left, right) => right.calls - left.calls || right.lastAt - left.lastAt)
}

/** Chamadas por bucket ao longo da janela, do mais antigo ao mais novo. */
export function timeline(events: readonly CallEvent[], now: number, windowMs: number, buckets: number): number[] {
  const size = Math.max(1, Math.floor(windowMs / buckets))
  const values = new Array<number>(buckets).fill(0)
  const start = now - windowMs
  for (const event of events) {
    if (event.at < start || event.at > now + 60_000) continue
    const index = Math.min(buckets - 1, Math.floor((event.at - start) / size))
    if (index >= 0) values[index] = (values[index] ?? 0) + 1
  }
  return values
}

export function totalCalls(events: readonly CallEvent[], now: number, windowMs: number): number {
  const since = now - windowMs
  let total = 0
  for (const event of events) {
    if (event.at >= since && event.at <= now + 60_000) total++
  }
  return total
}

export function windowLabel(ms: number): string {
  if (ms <= 600_000) return "10m"
  if (ms <= 3_600_000) return "1h"
  if (ms <= 21_600_000) return "6h"
  return "24h"
}

function pad(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

export function clock(at: number, now: number): string {
  const date = new Date(at)
  const today = new Date(now)
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  if (sameDay) return time
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)} ${time}`
}

function span(ms: number): string {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`
  const minutes = Math.round(ms / 60_000)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.round(hours / 24)}d`
}

export function relTime(at: number | null, now: number): string {
  if (at === null) return "—"
  const delta = now - at
  if (delta < 20_000) return "agora"
  return `há ${span(Math.max(0, delta))}`
}

export function timeOfDayLabel(at: number): string {
  return `${pad(new Date(at).getHours())}:${pad(new Date(at).getMinutes())}`
}

export { timeOfDay }
