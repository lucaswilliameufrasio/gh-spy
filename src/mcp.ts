/** Um servidor MCP mínimo sobre stdin/stdout: só tools de leitura, sem dependências. */

export interface McpTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** Anota a tool como somente leitura para o cliente. */
  readOnly: boolean
  run: (args: Record<string, unknown>) => unknown | Promise<unknown>
}

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]

type Json = Record<string, unknown>

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function objectOf(value: unknown): Json | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null
}

function send(message: Json): void {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function reply(id: unknown, result: unknown): void {
  send({ jsonrpc: "2.0", id, result })
}

function fail(id: unknown, code: number, message: string): void {
  send({ jsonrpc: "2.0", id, error: { code, message } })
}

function toolResult(value: unknown, isError: boolean): Json {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2)
  return { content: [{ type: "text", text }], isError }
}

function isThenable(value: unknown): value is Promise<unknown> {
  return typeof (value as { then?: unknown } | null)?.then === "function"
}

export function serveMcp(name: string, version: string, tools: readonly McpTool[]): void {
  const decoder = new TextDecoder()
  let buffer = ""
  let pending = 0
  let ended = false

  function maybeExit(): void {
    if (!ended || pending > 0) return
    // Deixa o stdout esvaziar antes de sair: numa pipe a escrita é assíncrona.
    setTimeout(() => process.exit(0), 10)
  }

  function call(id: unknown, toolName: string, args: Json): void {
    const tool = tools.find((candidate) => candidate.name === toolName)
    if (tool === undefined) {
      fail(id, -32602, `no tool "${toolName}"`)
      return
    }
    const settle = (value: unknown, isError: boolean): void => {
      pending--
      reply(id, toolResult(value, isError))
      maybeExit()
    }
    pending++
    try {
      const outcome = tool.run(args)
      if (isThenable(outcome)) {
        outcome.then(
          (value) => settle(value, false),
          (error: unknown) => settle(`erro: ${(error as Error).message}`, true),
        )
      } else {
        settle(outcome, false)
      }
    } catch (error) {
      settle(`erro: ${(error as Error).message}`, true)
    }
  }

  function handle(line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      fail(null, -32700, "not JSON")
      return
    }
    const message = objectOf(parsed)
    if (message === null || message["method"] === undefined) return
    const method = stringOf(message["method"])
    const id = message["id"] ?? null
    if (id === null) return
    const params = objectOf(message["params"]) ?? {}

    if (method === "initialize") {
      const asked = stringOf(params["protocolVersion"])
      const protocolVersion = PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0]
      reply(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name, title: name, version },
        instructions: `${name}: ferramentas de leitura. Nenhuma delas altera dados.`,
      })
      return
    }
    if (method === "ping") {
      reply(id, {})
      return
    }
    if (method === "tools/list") {
      reply(id, {
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: { readOnlyHint: tool.readOnly, destructiveHint: false },
        })),
      })
      return
    }
    if (method === "tools/call") {
      call(id, stringOf(params["name"]), objectOf(params["arguments"]) ?? {})
      return
    }
    fail(id, -32601, `no method "${method}"`)
  }

  process.stdin.on("data", (chunk: Uint8Array) => {
    buffer += decoder.decode(chunk, { stream: true })
    let end = buffer.indexOf("\n")
    while (end >= 0) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 1)
      if (line !== "") handle(line)
      end = buffer.indexOf("\n")
    }
  })
  process.stdin.on("end", () => {
    ended = true
    maybeExit()
  })
}
