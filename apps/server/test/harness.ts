import { expect, onTestFinished } from "bun:test"
import type { ServerDeps } from "../src/server"
import { SECRETS, TestServer as Server } from "./test-server"

export * from "./test-server"

/** Goes with the test that made it, which also fails when the logs have words or secrets in them. */
export class TestServer extends Server {
  constructor(deps: ServerDeps = {}, env: Record<string, string> = {}) {
    super(deps, env)
    onTestFinished(async () => {
      await this.close()
      const logs = JSON.stringify(this.logs)
      expect(this.logs.length).toBeGreaterThan(0)
      expect(logs).not.toMatch(/zebra|Threa/i)
      for (const secret of [...Object.values(SECRETS), ...this.tokens]) expect(logs).not.toContain(secret)
    })
  }
}
