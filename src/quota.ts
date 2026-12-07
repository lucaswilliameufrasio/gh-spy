/** Saldo real da cota do GitHub: lê o que o `gh api rate_limit` devolveu. */
import { execFile } from "node:child_process"
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export interface QuotaResource {
  limit: number
  remaining: number
  used: number
  /** Quando a janela reinicia, em ms. */
  resetAt: number
}

export interface Quota {
  core: QuotaResource
  graphql: QuotaResource | null
  fetchedAt: number
  error: string
}

export function realBinary(): string {
  return process.env.GH_SPY_REAL ?? "/usr/bin/gh"
}

export function quotaPath(dir: string): string {
  return join(dir, "quota.json")
}

function resourceOf(raw: unknown): QuotaResource | null {
  if (raw === null || typeof raw !== "object") return null
  const value = raw as Record<string, unknown>
  if (typeof value["limit"] !== "number") return null
  return {
    limit: value["limit"],
    remaining: typeof value["remaining"] === "number" ? value["remaining"] : 0,
    used: typeof value["used"] === "number" ? value["used"] : 0,
    resetAt: typeof value["reset"] === "number" ? value["reset"] * 1000 : 0,
  }
}

const EMPTY: QuotaResource = { limit: 0, remaining: 0, used: 0, resetAt: 0 }

/** Separa a resposta do `rate_limit`; testável sem rede. */
export function parseRateLimit(stdout: string, fetchedAt: number): Quota {
  try {
    const data = JSON.parse(stdout) as Record<string, unknown>
    const resources = (data["resources"] ?? {}) as Record<string, unknown>
    const core = resourceOf(resources["core"]) ?? resourceOf(data["rate"])
    const graphql = resourceOf(resources["graphql"])
    if (core === null) {
      return { core: EMPTY, graphql, fetchedAt, error: "resposta sem resources.core" }
    }
    return { core, graphql, fetchedAt, error: "" }
  } catch (error) {
    return { core: EMPTY, graphql: null, fetchedAt, error: (error as Error).message }
  }
}

export function readQuota(dir: string, now: number, ttl = 300_000): Quota | null {
  try {
    const parsed = JSON.parse(readFileSync(quotaPath(dir), "utf8")) as Quota
    if (typeof parsed.fetchedAt !== "number") return null
    if (now - parsed.fetchedAt > ttl) return null
    return parsed
  } catch {
    return null
  }
}

export function writeQuota(dir: string, quota: Quota): void {
  mkdirSync(dir, { recursive: true })
  const temporary = `${quotaPath(dir)}.tmp`
  writeFileSync(temporary, JSON.stringify(quota))
  renameSync(temporary, quotaPath(dir))
}

/** Uma amostra do saldo, para medir o consumo da conta ao longo do tempo. */
export interface QuotaSample {
  /** Instante da amostra, em ms. */
  at: number
  usedCore: number
  usedGraphql: number
  remainingCore: number
  /** Reinício da janela REST. Muda quando o contador REST zera. */
  resetCore: number
  /** Reinício da janela GraphQL; independente do REST. */
  resetGraphql: number
  /** Host da API consultada (`GH_HOST`, `github.com` por padrão). */
  host: string
}

/** Retenção do histórico: sete dias ou 200 mil linhas, o que vier primeiro. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000
const MAX_LINES = 200_000
const TAIL_BYTES = 8 * 1024

export function historyPath(dir: string): string {
  return join(dir, "quota.tsv")
}

/**
 * Aceita linhas `at\tusedCore\tusedGraphql\tremainingCore\tresetCore[\tresetGraphql\t host]`.
 * Linhas antigas de cinco colunas continuam válidas: o reset do GraphQL assume o
 * do core e o host fica vazio.
 */
export function parseQuotaHistory(text: string): QuotaSample[] {
  const samples: QuotaSample[] = []
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue
    const parts = line.split("\t")
    if (parts.length < 5) continue
    const numbers = parts.slice(0, 6).map((part) => Number(part))
    const fixed = numbers.slice(0, 5)
    if (fixed.some((value) => !Number.isFinite(value) || value < 0)) continue
    const resetCore = fixed[4] ?? 0
    const resetGraphql = parts.length >= 6 && Number.isFinite(numbers[5]) ? (numbers[5] ?? resetCore) : resetCore
    samples.push({
      at: fixed[0] ?? 0,
      usedCore: fixed[1] ?? 0,
      usedGraphql: fixed[2] ?? 0,
      remainingCore: fixed[3] ?? 0,
      resetCore,
      resetGraphql,
      host: parts[6]?.trim() ?? "",
    })
  }
  return samples
}

export function readQuotaHistory(dir: string, since: number): QuotaSample[] {
  try {
    const text = readFileSync(historyPath(dir), "utf8")
    return parseQuotaHistory(text).filter((sample) => sample.at >= since)
  } catch {
    return []
  }
}

/** Lê só o fim do arquivo: a última amostra basta para decidir se vale gravar. */
export function lastQuotaSample(dir: string): QuotaSample | null {
  try {
    const size = statSync(historyPath(dir)).size
    const start = Math.max(0, size - TAIL_BYTES)
    const text = readFileSync(historyPath(dir), "utf8")
    const tail = start === 0 ? text : text.slice(start)
    const body = start === 0 ? tail : tail.slice(tail.indexOf("\n") + 1)
    const samples = parseQuotaHistory(body)
    return samples[samples.length - 1] ?? null
  } catch {
    return null
  }
}

function currentHost(): string {
  return (process.env.GH_HOST ?? "github.com").trim() || "github.com"
}

function sampleLine(sample: QuotaSample): string {
  return [
    sample.at,
    sample.usedCore,
    sample.usedGraphql,
    sample.remainingCore,
    sample.resetCore,
    sample.resetGraphql,
    sample.host,
  ].join("\t")
}

/**
 * Grava a amostra no histórico. Uma amostra idêntica à última (contadores e
 * reinícios) é descartada: sem mudança não há informação nova.
 */
export function appendQuotaHistory(dir: string, quota: Quota, now = Date.now()): boolean {
  if (quota.error !== "" || quota.core.limit === 0) return false
  const sample: QuotaSample = {
    at: now,
    usedCore: quota.core.used,
    usedGraphql: quota.graphql?.used ?? 0,
    remainingCore: quota.core.remaining,
    resetCore: quota.core.resetAt,
    resetGraphql: quota.graphql?.resetAt ?? quota.core.resetAt,
    host: currentHost(),
  }
  const last = lastQuotaSample(dir)
  if (
    last !== null &&
    last.usedCore === sample.usedCore &&
    last.usedGraphql === sample.usedGraphql &&
    last.resetCore === sample.resetCore &&
    last.resetGraphql === sample.resetGraphql &&
    last.host === sample.host
  ) {
    return false
  }
  mkdirSync(dir, { recursive: true })
  appendFileSync(historyPath(dir), `${sampleLine(sample)}\n`)
  trimQuotaHistory(dir, now)
  return true
}

/** Descarta o que passou da retenção, reescrevendo o arquivo de forma atômica. */
export function trimQuotaHistory(dir: string, now: number): number {
  let text: string
  try {
    text = readFileSync(historyPath(dir), "utf8")
  } catch {
    return 0
  }
  const lines = text.split("\n").filter((line) => line.trim() !== "")
  let samples = parseQuotaHistory(text)
  const oldest = samples[0]
  const tooOld = oldest !== undefined && now - oldest.at > KEEP_MS
  const tooMany = lines.length > MAX_LINES
  if (!tooOld && !tooMany) return 0

  samples = samples.filter((sample) => now - sample.at <= KEEP_MS)
  if (samples.length > MAX_LINES) samples = samples.slice(samples.length - MAX_LINES)
  if (samples.length === lines.length) return 0
  const temporary = `${historyPath(dir)}.trim`
  writeFileSync(temporary, samples.length === 0 ? "" : `${samples.map(sampleLine).join("\n")}\n`)
  renameSync(temporary, historyPath(dir))
  return lines.length - samples.length
}

/** O endpoint /rate_limit não desconta do core; o TTL evita ruído. */
export function probeQuota(): Promise<Quota> {
  return new Promise((resolve) => {
    execFile(realBinary(), ["api", "rate_limit"], { timeout: 10_000 }, (error, stdout) => {
      const fetchedAt = Date.now()
      if (error) {
        resolve({ core: EMPTY, graphql: null, fetchedAt, error: error.message })
        return
      }
      resolve(parseRateLimit(stdout, fetchedAt))
    })
  })
}
