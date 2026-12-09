/** Texto do relatório `gh-spy gap`. */
import type { Gap } from "./gap.ts"

/**
 * Uma janela só mede consumo com duas amostras comparáveis do mesmo host.
 * Fora disso os contadores de `computeGap` ficam zerados e imprimi-los
 * sugeriria uma medição válida de consumo zero.
 */
export function gapMeasurable(gap: Gap): boolean {
  return gap.samples >= 2 && !gap.hostsMixed
}

export function renderGap(gap: Gap, now: number): string {
  const window = `${Math.round(gap.windowMs / 60_000)}min`
  if (gap.samples === 0) {
    return `gh-spy gap ${window}: ${gap.note}`
  }
  if (!gapMeasurable(gap)) {
    return [
      `gh-spy gap ${window} · ${gap.samples} amostra(s) entre ${new Date(gap.from).toISOString()} e ${new Date(gap.to).toISOString()}`,
      `diagnóstico: ${gap.note}`,
      `medido em ${new Date(now).toISOString()}`,
    ].join("\n")
  }
  const share = gap.usedCore === 0 ? 0 : Math.round((gap.unattributedMax / gap.usedCore) * 100)
  const lines = [
    `gh-spy gap ${window} · ${gap.samples} amostra(s) entre ${new Date(gap.from).toISOString()} e ${new Date(gap.to).toISOString()}`,
    `conta: ${gap.usedCore} REST (${gap.perMinute}/min) · ${gap.usedGraphql} GraphQL`,
    `shim:  ${gap.shimRest} REST · ${gap.shimGraphql} GraphQL`,
    `${gap.resetGap ? "pelo menos" : "aproximadamente"} ${gap.unattributedMax} REST (${share}%) sem explicação — cada comando registrado custa uma unidade ou mais`,
  ]
  if (gap.callers.length > 0) {
    lines.push("quem passou pelo shim:")
    for (const caller of gap.callers) {
      const who = caller.session === "" ? caller.root : caller.session
      lines.push(`  ${caller.calls} chamada(s) · ${caller.rest} REST · ${who} · ${caller.cwd}`)
    }
  }
  if (gap.note !== "") lines.push(`atenção: ${gap.note}`)
  lines.push(`medido em ${new Date(now).toISOString()}`)
  return lines.join("\n")
}
