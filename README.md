# gh-spy

Descobre quem está gastando a cota do `gh`: um shim chamado `gh` em
`~/.local/bin` anota cada chamada e repassa para o `/usr/bin/gh` verdadeiro.
Nada muda para quem chama. Um painel agrupa as chamadas por sessão de agente e
mostra o ritmo.

```
 gh espião · chamadas ao gh                                        agora   1h · 10 chamadas · 5 origens
 origem                                                  chamadas   10m   última comando
 bash (sem cwd)                                                 5     5    há 2m help ×2
 projeto · claude                                               2     2    há 4m pr view main ×2
 projects · …abc12345                                           1     1    agora --version
 opencode-pty (sem cwd)                                         1     1    há 3m api graphql
 ritmo · 1h
                                                        █
                                                     ▃ ▅█ ▃
 ↑↓ escolher   enter detalhes   / filtrar   1-4 janela   ctrl+r recarregar   ctrl+c sair
```

## Como funciona

`shim/gh` roda antes do gh real porque `~/.local/bin` vem primeiro no `PATH`.
Ele:

1. lê o `OPENCODE_SESSION_ID`/`CLAUDE_SESSION_ID` herdado, o `cwd` e a
   ancestralidade via `/proc` (sem `ps`, sem `awk`) até achar
   `opencode`, `claude`, `codex`, `grok` ou similar;
2. confere o orçamento da sessão e do total (`~/.config/gh-spy/limites.tsv`);
3. acrescenta uma linha em `~/.local/state/gh-spy/calls.tsv`:
   `@instante \t sessão \t processo \t diretório \t comando`;
4. `exec` no gh real. Se qualquer passo falhar, o gh segue normalmente.

## Orçamento

```
# chave <TAB> chamadas <TAB> minutos
global	4000	60
padrao	600	60
rest	2000	60
graphql	4000	60
```

`rest` e `graphql` são orçamentos por custo: `pr view/list/status`,
`issue view/list/status`, `search` e `api graphql` contam como GraphQL;
`pr checks/merge/create`, `run`, `repo` e `api` contam como REST. Assim o
core não zera por causa de `pr checks` enquanto o GraphQL tem folga.

A chave pode ser `global`, `padrao`, uma sessão (`ses_…`) ou um processo
(`claude:123`); a precedência é sessão → processo → padrão. O `global` vale
para todo mundo. Sem arquivo, o orçamento fica desligado.

O agente pode perguntar antes de uma rajada:

```
can_spend { "calls": 20 }
→ { "allowed": true, "own": { "remaining": 599 }, "global": { "remaining": 3994 } }
```

`can_spend` aceita `kind: "rest" | "graphql"` para conferir o orçamento por
custo. Só lê; não reserva nem consome. É consultivo: outra sessão pode gastar
entre a pergunta e a chamada. `list_callers` e `recent_calls` também devolvem o
custo de cada comando.

Estourou: o shim recusa a chamada com `gh-spy: orçamento … esgotado …` (exit 1)
e grava `!denied <comando>` no log, que aparece no painel e nas tools.
Qualquer erro no próprio orçamento libera a chamada — ele nunca trava o gh.

## Cota real

O endpoint `/rate_limit` não desconta da cota; ainda assim fica atrás de cache
de 5 min no `quota.json` para não virar ruído. O painel mostra `restam core/limite · gql N (reset HH:MM)`.
REST (`core`) e GraphQL têm cotas separadas: esgotar `core` ainda deixa
`gh pr view/list` funcionando, porque eles usam GraphQL.

Só o subcomando é registrado (`pr view`, `api graphql`), nunca corpos de PR,
cabeçalhos ou tokens. A exceção é `api`: o caminho entra
(`api /repos/x/actions/runs`) porque sem ele não dá para saber qual endpoint
está gastando a cota.

O painel também lê o formato antigo `calls.log`
(`HH:MM:SS \t comando \t origem`), então dados de um shim anterior continuam
aparecendo.

## Consumo da conta e o que não tem explicação

O shim vê as chamadas de shell, não o consumo real da conta. Para medir a
diferença:

```sh
gh-spy sample              # grava uma amostra do /rate_limit em quota.tsv
gh-spy gap --minutes=60    # compara a conta com o que passou pelo shim
```

Num timer (`*/1 * * * * gh-spy sample`), o histórico delimita o período. O
`gap` mostra o intervalo realmente medido, o consumo da conta, o que o shim
registrou e quanto **não tem explicação**.

Limitações conhecidas:

- o custo por comando é estimado pela classificação REST/GraphQL, então o
  número é aproximado: uma chamada REST que o shim classificou de outro jeito
  aparece como não explicada;
- o instante do shim é o da chamada, não o da resposta da API; comandos na
  borda da janela podem cair de um lado ou do outro;
- amostras identificam o host, não a conta. Trocou de conta no mesmo host?
  apague `quota.tsv` e `quota.tsv.1`;
- o histórico guarda sete dias: ao passar disso, rotaciona para `quota.tsv.1`,
  que não é lido como passado — a leitura usa o arquivo atual e o rotacionado.

## MCP

`gh-spy mcp` sobe um servidor MCP em stdin/stdout, só leitura, sem abrir o
painel:

| tool | o que devolve |
|---|---|
| `list_callers` | chamadas agrupadas por sessão/processo numa janela (`10m`, `1h`, `6h`, `24h`), com os comandos mais usados |
| `recent_calls` | as chamadas mais recentes com sessão, diretório e comando (`limit`, `query`) |
| `can_spend` | consulta o orçamento da sessão e do global sem consumir; `calls` diz quantas pretende |
| `get_quota` | saldo core/GraphQL e reset; cache de 5 min, `fresh` força a API (não desconta do core) |

```json
"mcp": {
  "gh-spy": { "type": "local", "command": ["gh-spy", "mcp"], "enabled": true }
}
```

## Instalação

```sh
npm install
npm run build                    # binário nativo com scriptc (opcional)
ln -sfn "$PWD/shim/gh" ~/.local/bin/gh
ln -sfn "$PWD/bin/gh-spy" ~/.local/bin/gh-spy
```

Confira que o shim está na frente:

```sh
command -v gh     # deve ser ~/.local/bin/gh
gh --version      # continua funcionando
gh-spy            # abre o painel
```

## Remover

```sh
rm ~/.local/bin/gh ~/.local/bin/gh-spy
```

O gh real volta a ser chamado direto. O log em `~/.local/state/gh-spy` pode
ficar ou ser apagado.

## Variáveis

- `GH_SPY_DIR` — pasta do log (padrão `~/.local/state/gh-spy`).
- `GH_SPY_REAL` — caminho do gh real (padrão `/usr/bin/gh`).

## Teclas

`↑↓` escolhe, `enter` detalha a sessão, `/` filtra, `1/2/3/4` troca a janela
(10m/1h/6h/24h), `ctrl+r` relê o log, `ctrl+c` sai.

## Limites

- O orçamento conta **chamadas**, não pontos; GraphQL e REST são cotas
  separadas no GitHub. Para o saldo real, use `get_quota` ou o cabeçalho.
- Sessão vem do ambiente do agente. Sem `OPENCODE_SESSION_ID` (ou equivalente),
  o agrupamento cai no processo e no diretório.
- Chamadas feitas por outro usuário da máquina não passam por este shim.
