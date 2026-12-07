/** Classifica o custo provável de um comando do gh: REST, GraphQL ou nenhum. */

export type Cost = "rest" | "graphql" | "other"

export function costOf(command: string): Cost {
  const parts = command.trim().toLowerCase().split(/\s+/)
  const first = parts[0] ?? ""
  const second = parts[1] ?? ""

  if (first === "" || first === "help" || first === "completion" || first === "--version" || first === "-v") {
    return "other"
  }
  if (first === "api") return second === "graphql" ? "graphql" : "rest"
  if (first === "search") return "graphql"
  if (first === "pr" || first === "issue") {
    if (second === "view" || second === "list" || second === "status") return "graphql"
    return "rest"
  }
  if (first === "repo") return second === "view" ? "graphql" : "rest"
  return "rest"
}

export function costLabel(cost: Cost): string {
  if (cost === "graphql") return "gql"
  if (cost === "rest") return "rest"
  return "—"
}
