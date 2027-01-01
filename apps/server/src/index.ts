import { buildDist, readWeb, serveWeb } from "@sooth/web"
import { ConfigError, parseConfig, type Config } from "./config"
import { importSqlite } from "./import-sqlite"
import { consoleLog } from "./log"
import { createServer } from "./server"

function loadConfig(): Config {
  try {
    return parseConfig(process.env)
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    console.error(error.message)
    process.exit(1)
  }
}

/** Outside production every page load builds the app, so a reload shows the latest changes. */
async function loadWeb() {
  if (process.env.NODE_ENV === "production") {
    const files = await readWeb()
    return serveWeb(() => files)
  }
  const build = () => buildDist().then(readWeb)
  let files = build()
  return serveWeb((path) => (path.includes(".") ? files : (files = files.then(build, build))))
}

const config = loadConfig()
if (process.env.DATA_DIR) {
  const imported = await importSqlite(config.databaseUrl, process.env.DATA_DIR)
  consoleLog(imported ? "imported" : "imported_before", imported ?? {})
}
const server = await createServer(config, { web: await loadWeb() })
let stopping = false
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, async () => {
    if (stopping) return
    stopping = true
    await server.stop()
    process.exit(0)
  })
}
