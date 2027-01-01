import { createBlobs } from "@sooth/server/blobs"
import { parseBlobs } from "@sooth/server/config"
import { connect } from "@sooth/server/db"
import { consoleLog, describeError } from "@sooth/server/log"
import { runOrTell } from "./alert"
import { accept, backUp, restore } from "./backup"

const USAGE = `Backs up the database in DATABASE_URL to the bucket in S3_*, if something changed. Tells at ALERT_URL
when that keeps failing, with what Slack's incoming webhooks take.

  restore   fills an empty database with the newest backup, and backs that one up from then on
  accept    backs up this database from now on, although it isn't the one that the backup is of`

const { DATABASE_URL: databaseUrl, ALERT_URL: alertUrl } = process.env
const command = process.argv[2] ?? "backup"
if (!databaseUrl || !["backup", "restore", "accept"].includes(command)) {
  console.error(USAGE)
  process.exit(2)
}
if (command === "backup") {
  const job = () => backUp(databaseUrl, createBlobs(parseBlobs(process.env, true)), consoleLog)
  // Something that hangs would keep it going.
  process.exit((await runOrTell(job, { alertUrl, log: consoleLog })) ? 0 : 1)
}
try {
  const blobs = createBlobs(parseBlobs(process.env, true))
  if (command === "restore") await restore(databaseUrl, blobs, consoleLog)
  else {
    const sql = connect(databaseUrl)
    await accept(sql, blobs)
    await sql.end()
  }
} catch (error) {
  consoleLog(`${command}_failed`, describeError(error))
  process.exit(1)
}
