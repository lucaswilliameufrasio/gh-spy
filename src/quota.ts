/** Saldo real da cota do GitHub: lê o que o `gh api rate_limit` devolveu. */
import { execFile } from "node:child_process"
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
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

/** Retenção e tamanho: o arquivo rotaciona em vez de ser reescrito. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000
const MAX_BYTES = 4 * 1024 * 1024
/** Mesmo sem mudança, grava no máximo uma amostra a cada 30 s. */
const HEARTBEAT_MS = 30_000
const LOCK_STALE_MS = 30_000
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
  return readQuotaHistoryResult(dir, since).samples
}

/**
 * Lê o histórico atual e o rotacionado, porque uma janela longa pode atravessar
 * a rotação. Diferencia "sem amostra" de "não consegui ler".
 */
export function readQuotaHistoryResult(dir: string, since: number): { samples: QuotaSample[]; error: string } {
  const samples: QuotaSample[] = []
  const seen = new Set<number>()
  for (const path of [`${historyPath(dir)}.1`, historyPath(dir)]) {
    let text: string
    try {
      text = readFileSync(path, "utf8")
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") continue
      return { samples: samples.sort((a, b) => a.at - b.at), error: `não consegui ler ${path}: ${(error as Error).message}` }
    }
    for (const sample of parseQuotaHistory(text)) {
      if (sample.at < since || seen.has(sample.at)) continue
      seen.add(sample.at)
      samples.push(sample)
    }
  }
  samples.sort((a, b) => a.at - b.at)
  return { samples, error: "" }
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
  // A amostra vale pelo instante da consulta: duas consultas concorrentes podem
  // terminar (e gravar) fora de ordem, e uma resposta antiga gravada por último
  // pareceria uma queda do contador.
  const at = Number.isFinite(quota.fetchedAt) && quota.fetchedAt > 0 ? quota.fetchedAt : now
  const sample: QuotaSample = {
    at,
    usedCore: quota.core.used,
    usedGraphql: quota.graphql?.used ?? 0,
    remainingCore: quota.core.remaining,
    resetCore: quota.core.resetAt,
    resetGraphql: quota.graphql?.resetAt ?? quota.core.resetAt,
    host: currentHost(),
  }
  rotateQuotaHistory(dir, now)
  const last = lastQuotaSample(dir)
  // Resposta anterior à última amostra já registrada não é comparável: descartá-la
  // evita que deltaOf leia a queda como reinício e some o valor absoluto de novo.
  if (last !== null && sample.at <= last.at) return false
  if (
    last !== null &&
    sample.at - last.at < HEARTBEAT_MS &&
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
  return true
}

/**
 * Rotaciona o histórico para `quota.tsv.1` quando ele passa do tamanho ou da
 * retenção. `rename` é atômico: nenhuma linha é reescrita, então um append
 * concorrente cai no arquivo antigo em vez de ser perdido. O arquivo anterior é
 * substituído na próxima rotação, o que limita o total a cerca do dobro.
 */
export function rotateQuotaHistory(dir: string, now: number): boolean {
  let size: number
  try {
    size = statSync(historyPath(dir)).size
  } catch {
    return false
  }
  if (!needsRotation(dir, size, now)) return false
  const lock = `${historyPath(dir)}.lock`
  if (!takeLock(lock, now)) return false
  try {
    // Outro processo pode ter rotacionado entre a leitura e o lock.
    const current = statSync(historyPath(dir)).size
    if (!needsRotation(dir, current, now)) return false
    renameSync(historyPath(dir), `${historyPath(dir)}.1`)
    return true
  } catch {
    return false
  } finally {
    try {
      unlinkSync(lock)
    } catch {
      // Sem lock para remover: nada a fazer.
    }
  }
}

function needsRotation(dir: string, size: number, now: number): boolean {
  if (size > MAX_BYTES) return true
  try {
    const oldest = parseQuotaHistory(readFileSync(historyPath(dir), "utf8"))[0]
    return oldest !== undefined && now - oldest.at > KEEP_MS
  } catch {
    return false
  }
}

/** Lock com prazo: um processo morto não trava a rotação para sempre. */
function takeLock(lock: string, now: number): boolean {
  try {
    const fd = openSync(lock, "wx")
    closeSync(fd)
    return true
  } catch {
    try {
      if (now - statSync(lock).mtimeMs > LOCK_STALE_MS) {
        unlinkSync(lock)
        const fd = openSync(lock, "wx")
        closeSync(fd)
        return true
      }
    } catch {
      return false
    }
    return false
  }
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
