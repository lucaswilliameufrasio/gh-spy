/** Tools de leitura do espião: quem chamou o gh e o que chamou. */
import { readEvents } from "./logs.ts"
import { canSpend, limitsPath, readLimits } from "./budget.ts"
import { costOf } from "./cost.ts"
import { computeGap } from "./gap.ts"
import type { McpTool } from "./mcp.ts"
import { clock, groupCalls } from "./model.ts"
import { appendQuotaHistory, probeQuota, readQuota, readQuotaHistoryResult, writeQuota } from "./quota.ts"

const WINDOWS: Record<string, number> = {
  "10m": 600_000,
  "1h": 3_600_000,
  "6h": 21_600_000,
  "24h": 86_400_000,
}

export function ghSpyTools(dir: string): McpTool[] {
  return [
    {
      name: "list_callers",
      description:
        "Agrupa as chamadas ao gh por sessão/processo numa janela e mostra quem mais chama e o que chama.",
      readOnly: true,
      inputSchema: {
        type: "object",
        properties: {
          window: { type: "string", enum: ["10m", "1h", "6h", "24h"], description: "janela (padrão 1h)" },
        },
        additionalProperties: false,
      },
      run: (args) => {
        const now = Date.now()
        const asked = typeof args["window"] === "string" ? args["window"] : ""
        const label = asked in WINDOWS ? asked : "1h"
        const windowMs = WINDOWS[label] ?? 3_600_000
        const data = readEvents(dir, now)
        if (data.error !== "") throw new Error(data.error)
        const groups = groupCalls(data.events, now, windowMs)
        return {
          window: label,
          sources: data.sources,
          count: groups.length,
          callers: groups.map((group) => ({
            key: group.key,
            label: group.label,
            session: group.session === "" ? null : group.session,
            root: group.root === "" ? null : group.root,
            cwd: group.cwd === "" ? null : group.cwd,
            calls: group.calls,
            last10: group.last10,
            lastAt: new Date(group.lastAt).toISOString(),
            costs: group.costs,
            commands: group.commands.map((command) => ({ name: command.name, count: command.count, cost: command.cost })),
          })),
        }
      },
    },
    {
      name: "recent_calls",
      description: "Lista as chamadas ao gh mais recentes, com sessão, diretório e comando.",
      readOnly: true,
      inputSchema: {
        type: "object",
        properties: {
          limit: { type: "integer", description: "máximo de chamadas (padrão 30)" },
          query: { type: "string", description: "busca no comando, diretório, sessão ou processo" },
        },
        additionalProperties: false,
      },
      run: (args) => {
        const now = Date.now()
        const requested = typeof args["limit"] === "number" ? args["limit"] : 30
        const limit = Math.max(1, Math.min(500, Math.floor(requested)))
        const query = typeof args["query"] === "string" ? args["query"].toLowerCase() : ""
        const data = readEvents(dir, now)
        if (data.error !== "") throw new Error(data.error)
        const calls = data.events
          .filter((event) => {
            if (event.at > now + 60_000) return false
            if (query === "") return true
            return [event.command, event.cwd, event.session, event.root]
              .join(" ")
              .toLowerCase()
              .includes(query)
          })
          .sort((left, right) => right.at - left.at)
          .slice(0, limit)
        return {
          count: calls.length,
          calls: calls.map((event) => ({
            at: new Date(event.at).toISOString(),
            time: clock(event.at, now),
            session: event.session === "" ? null : event.session,
            root: event.root === "" ? null : event.root,
            cwd: event.cwd === "" ? null : event.cwd,
            command: event.command,
            cost: costOf(event.command),
          })),
        }
      },
    },
    {
      name: "can_spend",
      description:
        "Diz se esta sessão pode fazer N chamadas agora dentro do orçamento do shim, sem consumir nada. Inclui o saldo da cota quando há cache.",
      readOnly: true,
      inputSchema: {
        type: "object",
        properties: {
          calls: { type: "integer", description: "quantas chamadas pretende fazer (padrão 1)" },
          kind: {
            type: "string",
            enum: ["rest", "graphql", "other"],
            description: "tipo de chamada, para conferir o orçamento por custo",
          },
        },
        additionalProperties: false,
      },
      run: (args) => {
        const now = Date.now()
        const requested = typeof args["calls"] === "number" ? Math.max(1, Math.floor(args["calls"])) : 1
        const who = process.env.OPENCODE_SESSION_ID ?? process.env.CLAUDE_SESSION_ID ?? "shell"
        const kind = args["kind"] === "rest" ? "rest" : args["kind"] === "graphql" ? "graphql" : "other"
        const check = canSpend(dir, readLimits(limitsPath()), who, requested, now, "", kind)
        const quota = readQuota(dir, now)
        return {
          ...check,
          requested,
          limitsFile: limitsPath(),
          quota:
            quota === null || quota.error !== ""
              ? null
              : { core: quota.core, graphql: quota.graphql, fetchedAt: new Date(quota.fetchedAt).toISOString() },
        }
      },
    },
    {
      name: "get_quota",
      description:
        "Saldo da cota do GitHub (core e GraphQL), quando reinicia e quanto do consumo da última hora nenhum comando registrado explica. Usa cache de 5 min; com `fresh` consulta a API (não desconta do core).",
      readOnly: true,
      inputSchema: {
        type: "object",
        properties: { fresh: { type: "boolean", description: "consulta a API agora, ignorando o cache" } },
        additionalProperties: false,
      },
      run: async (args) => {
        const now = Date.now()
        const cached = readQuota(dir, now)
        const quota = cached !== null && args["fresh"] !== true ? cached : await probeQuota()
        if (quota !== cached) {
          writeQuota(dir, quota)
          appendQuotaHistory(dir, quota)
        }
        const events = readEvents(dir, now)
        const history = readQuotaHistoryResult(dir, now - 3_600_000)
        const gap = computeGap(history.samples, events.events, now, 3_600_000, {
          logsTruncated: events.truncated,
          logsError: events.error,
          historyError: history.error,
        })
        return { ...quota, cached: quota === cached, gap }
      },
    },
  ]
}
