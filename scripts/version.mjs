import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
const body = `// Gerado de package.json por scripts/version.mjs; nao edite a mao.\nexport const VERSION = ${JSON.stringify(pkg.version)}\n`
writeFileSync(join(root, "src", "version.ts"), body)
