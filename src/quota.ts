/** Saldo real da cota do GitHub: lê o que o `gh api rate_limit` devolveu. */
import { execFile } from "node:child_process"
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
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
  /** Quando a janela reinicia, em ms. Muda quando o contador zera. */
  resetAt: number
}

export function historyPath(dir: string): string {
  return join(dir, "quota.tsv")
}

/** Aceita linhas `at\tusedCore\tusedGraphql\tremainingCore\tresetAt` e ignora o resto. */
export function parseQuotaHistory(text: string): QuotaSample[] {
  const samples: QuotaSample[] = []
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue
    const parts = line.split("\t")
    if (parts.length < 5) continue
    const numbers = parts.slice(0, 5).map((part) => Number(part))
    if (numbers.some((value) => !Number.isFinite(value) || value < 0)) continue
    samples.push({
      at: numbers[0] ?? 0,
      usedCore: numbers[1] ?? 0,
      usedGraphql: numbers[2] ?? 0,
      remainingCore: numbers[3] ?? 0,
      resetAt: numbers[4] ?? 0,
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

/**
 * Grava a amostra no histórico. Amostras seguidas com o mesmo `used` dentro de
 * dez segundos são descartadas para o arquivo não crescer sem informação nova.
 */
export function appendQuotaHistory(dir: string, quota: Quota, now = Date.now()): boolean {
  if (quota.error !== "" || quota.core.limit === 0) return false
  const recent = readQuotaHistory(dir, now - 10_000)
  const last = recent[recent.length - 1]
  if (last !== undefined && last.usedCore === quota.core.used && last.resetAt === quota.core.resetAt) {
    return false
  }
  mkdirSync(dir, { recursive: true })
  const line = [
    now,
    quota.core.used,
    quota.graphql?.used ?? 0,
    quota.core.remaining,
    quota.core.resetAt,
  ].join("\t")
  appendFileSync(historyPath(dir), `${line}\n`)
  return true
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
