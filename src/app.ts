/** Painel do espião: quem chamou o gh, quantas vezes e em que ritmo. */
import {
  type AppOptions,
  drawSparkline,
  type Frame,
  Input,
  type Key,
  matchesShortcut,
  type Rect,
  type StyleInput,
  Table,
  type TableColumn,
  type TableRow,
  text,
} from "tui"

import { costLabel, costOf } from "./cost.ts"
import type { SpyData } from "./logs.ts"
import type { Quota } from "./quota.ts"
import {
  type CallGroup,
  clock,
  groupCalls,
  relTime,
  shortSession,
  timeline,
  totalCalls,
  windowLabel,
} from "./model.ts"

export interface GhSpyOptions {
  load: () => SpyData
  refreshMs?: number
  now?: () => number
  onQuit?: () => void
  /** Dispara uma nova leitura da cota (custa uma chamada). */
  onRefreshQuota?: () => void
}

type Mode = "list" | "filter" | "detail"

const WINDOWS = [600_000, 3_600_000, 21_600_000, 86_400_000]

const CALLS_WIDTH = 9
const RECENT_WIDTH = 5
const LAST_WIDTH = 8
const COMMAND_WIDTH = 22

function pad(value: string, size: number): string {
  return value.length >= size ? value : value + " ".repeat(size - value.length)
}

function clip(value: string, size: number): string {
  return value.length <= size ? value : `${value.slice(0, Math.max(0, size - 1))}…`
}

export function createGhSpy(options: GhSpyOptions): AppOptions {
  const refreshMs = options.refreshMs ?? 2000
  const now = options.now ?? (() => Date.now())
  const onQuit = options.onQuit ?? (() => process.exit(0))
  const onRefreshQuota = options.onRefreshQuota ?? (() => {})

  let data: SpyData = { events: [], sources: [], error: "", truncated: false }
  let loadedAt = 0
  let windowMs = 3_600_000
  let mode: Mode = "list"
  let query = ""
  let cursor: string | null = null
  let detailKey: string | null = null
  let navigate: ((key: Key) => boolean) | null = null

  function reload(): void {
    try {
      data = options.load()
    } catch (error) {
      data = { events: [], sources: [], error: (error as Error).message, truncated: false }
    }
    loadedAt = now()
  }

  function ensureLoad(): void {
    if (now() - loadedAt >= refreshMs) reload()
  }

  function groups(): CallGroup[] {
    const list = groupCalls(data.events, now(), windowMs)
    if (query.trim() === "") return list
    const needle = query.trim().toLowerCase()
    return list.filter(
      (group) =>
        group.label.toLowerCase().includes(needle) ||
        group.cwd.toLowerCase().includes(needle) ||
        group.session.toLowerCase().includes(needle) ||
        group.root.toLowerCase().includes(needle) ||
        group.commands.some((command) => command.name.toLowerCase().includes(needle)),
    )
  }

  function openDetail(key: string | null): void {
    if (key === null) return
    detailKey = key
    mode = "detail"
  }

  function drawHeader(frame: Frame): void {
    const right = frame.rect.columns - 2
    let x = text(frame, 1, 0, "gh espião", frame.theme.heading, frame.rect)
    x = text(frame, x, 0, " · chamadas ao gh", frame.theme.muted, frame.rect)

    const quota: Quota | null = data.quota ?? null
    if (quota !== null && quota.error === "" && quota.core.limit > 0) {
      const low = quota.core.remaining < quota.core.limit * 0.1
      const gql = quota.graphql !== null ? ` · gql ${quota.graphql.remaining}` : ""
      x = text(
        frame,
        x,
        0,
        ` · restam ${quota.core.remaining}/${quota.core.limit}${gql}`,
        low ? frame.theme.destructive : frame.theme.muted,
        frame.rect,
      )
      if (frame.rect.columns >= 110 && quota.core.resetAt > 0) {
        x = text(frame, x, 0, ` (reset ${clock(quota.core.resetAt, now())})`, frame.theme.muted, frame.rect)
      }
    }

    const total = totalCalls(data.events, now(), windowMs)
    const list = groupCalls(data.events, now(), windowMs)
    const since = now() - windowMs
    let rest = 0
    let gql = 0
    for (const event of data.events) {
      if (event.at < since) continue
      const cost = costOf(event.command)
      if (cost === "rest") rest++
      else if (cost === "graphql") gql++
    }
    const segments: Array<{ text: string; style: StyleInput }> = [
      { text: relTime(loadedAt || null, now()), style: frame.theme.muted },
      { text: `rest ${rest} · gql ${gql}`, style: frame.theme.muted },
      { text: `${windowLabel(windowMs)} · ${total} chamadas · ${list.length} origens`, style: frame.theme.muted },
    ]

    let cursor = right
    for (let index = segments.length - 1; index >= 0; index--) {
      const segment = segments[index]
      if (!segment) continue
      const at = cursor - segment.text.length
      if (at <= x + 1) break
      text(frame, at, 0, segment.text, segment.style, frame.rect)
      cursor = at - 3
    }
  }

  function drawFilter(frame: Frame): void {
    const rect: Rect = { x: 1, y: 1, columns: frame.rect.columns - 2, rows: 1 }
    Input.Root(
      frame,
      {
        id: "filtro",
        label: "Filtro",
        value: query,
        placeholder: "filtrar por sessão, projeto, comando…",
        onValueChange: (value) => {
          query = value
        },
        onSubmit: () => {
          mode = "list"
        },
      },
      (root) => Input.Field(root, rect),
    )
    const field = frame.focusables.find((focusable) => focusable.id.startsWith("filtro/"))
    if (field) frame.focused = field.id
  }

  function drawList(frame: Frame, list: CallGroup[], rect: Rect): void {
    if (list.length === 0) {
      text(frame, 2, 2, "Nenhuma chamada na janela. O shim está instalado em ~/.local/bin/gh?", frame.theme.muted)
      return
    }

    if (cursor === null || !list.some((group) => group.key === cursor)) {
      cursor = list[0]?.key ?? null
    }

    const columns: TableColumn[] = [
      { label: "origem" },
      { label: "chamadas", width: CALLS_WIDTH, align: "right" },
      { label: "10m", width: RECENT_WIDTH, align: "right" },
      { label: "última", width: LAST_WIDTH, align: "right" },
      { label: "comando", width: COMMAND_WIDTH },
    ]

    const rows: TableRow[] = list.map((group) => {
      const top = group.commands[0]
      return {
        value: group.key,
        cells: [
          group.label,
          String(group.calls),
          group.last10 === 0 ? "—" : String(group.last10),
          relTime(group.lastAt, now()),
          top === undefined ? "—" : `${top.name}${top.count > 1 ? ` ×${top.count}` : ""}`,
        ],
      }
    })

    Table.Root(
      frame,
      {
        id: "origens",
        label: "Origens",
        columns,
        rows,
        value: "",
        highlighted: cursor ?? undefined,
        loop: false,
        onHighlight: (value) => {
          cursor = value
        },
        onValueChange: (value) => {
          frame.redraw()
          openDetail(value)
        },
      },
      (root) => {
        navigate = root.api.navigate
        Table.Content(root, rect)
      },
    )
  }

  function drawSpark(frame: Frame, y: number): void {
    const buckets = Math.max(6, Math.min(60, frame.rect.columns - 2))
    const values = timeline(data.events, now(), windowMs, buckets)
    text(frame, 1, y, `ritmo · ${windowLabel(windowMs)}`, frame.theme.muted)
    drawSparkline(frame, { x: 1, y: y + 1, columns: buckets, rows: 2 }, values, {
      style: frame.theme.primary,
    })
  }

  function drawDetail(frame: Frame, group: CallGroup, rect: Rect): void {
    const widths = 11
    let y = rect.y
    const field = (name: string, value: string): void => {
      text(frame, rect.x, y, pad(name, widths), frame.theme.muted, rect)
      text(frame, rect.x + widths, y, value, undefined, rect)
      y++
    }

    text(frame, rect.x, y, group.label, frame.theme.heading, rect)
    y++
    text(frame, rect.x, y, "─".repeat(Math.max(0, rect.columns)), frame.theme.muted, rect)
    y += 2

    field("sessão", group.session === "" ? "—" : group.session)
    field("processo", group.root === "" ? "—" : group.root)
    field("diretório", group.cwd === "" ? "—" : group.cwd)
    field("chamadas", `${group.calls} na janela · ${group.last10} nos últimos 10m`)
    field("período", `${clock(group.firstAt, now())} → ${clock(group.lastAt, now())}`)
    y++

    text(frame, rect.x, y, "comandos", frame.theme.muted, rect)
    y++
    for (const command of group.commands) {
      text(frame, rect.x, y, `${String(command.count).padStart(4)}  ${costLabel(command.cost).padEnd(4)} ${command.name}`, undefined, rect)
      y++
    }
    y++

    text(frame, rect.x, y, "chamadas recentes", frame.theme.muted, rect)
    y++
    for (const event of group.recent) {
      if (y >= rect.y + rect.rows) break
      text(frame, rect.x, y, `${clock(event.at, now())}  ${event.command || "(vazio)"}`, undefined, rect)
      y++
      if (event.origin !== "" && event.version === 1) {
        text(frame, rect.x + 2, y, clip(event.origin, rect.columns - 2), frame.theme.muted, rect)
        y++
      }
    }
  }

  function drawFooter(frame: Frame): void {
    const y = frame.rect.rows - 1
    const hint = (key: string, what: string, x: number): number => {
      const next = text(frame, x, y, key, frame.theme.muted)
      return text(frame, next, y, ` ${what}  `, frame.theme.muted)
    }

    let x = 1
    if (mode === "detail") {
      x = hint("esc", "voltar", x)
      x = hint("1-4", "janela", x)
      x = hint("ctrl+r", "recarregar", x)
      x = hint("ctrl+c", "sair", x)
    } else if (mode === "filter") {
      x = hint("enter", "aplicar", x)
      x = hint("esc", "limpar", x)
      x = hint("↑↓", "escolher", x)
    } else {
      x = hint("↑↓", "escolher", x)
      x = hint("enter", "detalhes", x)
      x = hint("/", "filtrar", x)
      x = hint("1-4", "janela", x)
      x = hint("ctrl+r", "recarregar", x)
      x = hint("ctrl+c", "sair", x)
    }

    const label = `${windowLabel(windowMs)}`
    if (frame.rect.columns - label.length - 1 > x) {
      text(frame, frame.rect.columns - label.length - 1, y, label, frame.theme.muted)
    }
  }

  return {
    fps: 1,
    view: (frame) => {
      ensureLoad()
      const list = groups()
      drawHeader(frame)

      if (mode === "filter") {
        drawFilter(frame)
      } else if (data.error !== "") {
        text(frame, 1, 1, data.error, frame.theme.destructive, frame.rect)
      } else if (data.sources.length === 0) {
        text(frame, 1, 1, "Nenhum log em ~/.local/state/gh-spy. Instale o shim (veja o README).", frame.theme.muted)
      } else if (query !== "") {
        text(frame, 1, 1, `filtro: ${query}`, frame.theme.primary)
      }

      const sparkline = mode !== "detail" && frame.rect.rows >= 16
      const contentRows = frame.rect.rows - 2 - (sparkline ? 4 : 0) - 1
      const rect: Rect = { x: 1, y: 2, columns: frame.rect.columns - 2, rows: Math.max(1, contentRows) }

      if (mode === "detail") {
        const found = list.find((group) => group.key === detailKey) ?? null
        if (found === null) mode = "list"
        else drawDetail(frame, found, { ...rect, rows: frame.rect.rows - 3 })
      }
      if (mode !== "detail") {
        drawList(frame, list, rect)
        if (sparkline) drawSpark(frame, frame.rect.rows - 5)
      }

      drawFooter(frame)
    },

    keys: (key, frame) => {
      if (matchesShortcut(key, "ctrl+c")) {
        onQuit()
        return true
      }

      if (matchesShortcut(key, "1")) {
        windowMs = WINDOWS[0] ?? windowMs
        return true
      }
      if (matchesShortcut(key, "2")) {
        windowMs = WINDOWS[1] ?? windowMs
        return true
      }
      if (matchesShortcut(key, "3")) {
        windowMs = WINDOWS[2] ?? windowMs
        return true
      }
      if (matchesShortcut(key, "4")) {
        windowMs = WINDOWS[3] ?? windowMs
        return true
      }

      if (mode === "detail") {
        if (matchesShortcut(key, "escape") || matchesShortcut(key, "enter")) {
          mode = "list"
          return true
        }
        if (matchesShortcut(key, "ctrl+r")) {
          reload()
          onRefreshQuota()
          return true
        }
        return false
      }

      if (mode === "filter") {
        if (matchesShortcut(key, "escape") || matchesShortcut(key, "enter")) {
          mode = "list"
          return true
        }
        if (matchesShortcut(key, "up") || matchesShortcut(key, "down")) {
          return navigate?.(key) ?? false
        }
        return false
      }

      if (matchesShortcut(key, "enter")) {
        openDetail(cursor)
        return true
      }
      if (matchesShortcut(key, "/")) {
        mode = "filter"
        return true
      }
      if (matchesShortcut(key, "ctrl+r")) {
        reload()
        onRefreshQuota()
        return true
      }
      if (matchesShortcut(key, "up") || matchesShortcut(key, "down")) {
        return navigate?.(key) ?? false
      }
      return false
    },
  }
}
