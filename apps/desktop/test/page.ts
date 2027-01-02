import { until } from "./until"

interface Answer {
  result?: { result: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text: string } }
  error?: { message: string }
}

/**
 * One page of the app, over Chromium's debugging protocol. Playwright would do all of this, but its connection to
 * Electron gets stuck now and then when Bun runs it.
 */
export class Page {
  private readonly answers = new Map<number, (answer: Answer) => void>()
  private lastId = 0

  private constructor(
    private readonly socket: WebSocket,
    problems: string[],
  ) {
    socket.addEventListener("message", ({ data }) => {
      const { id, method, params, ...answer } = JSON.parse(data as string)
      if (method === "Runtime.exceptionThrown") {
        const { exception, text } = params.exceptionDetails
        problems.push(exception?.description ?? text)
      } else if (method === "Log.entryAdded" && params.entry.level === "error") problems.push(params.entry.text)
      this.answers.get(id)?.(answer)
      this.answers.delete(id)
    })
  }

  static async open(url: string, problems: string[]): Promise<Page> {
    const socket = new WebSocket(url)
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve)
      socket.addEventListener("error", reject)
    })
    const page = new Page(socket, problems)
    await Promise.all([page.send("Runtime.enable"), page.send("Log.enable")])
    return page
  }

  private send(method: string, params: object = {}): Promise<Answer> {
    const id = ++this.lastId
    return new Promise((resolve) => {
      this.answers.set(id, resolve)
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  /** Runs the function there. It can't use anything from here but its arguments. */
  async run<Args extends unknown[], T>(work: (...args: Args) => T, ...args: Args): Promise<Awaited<T>> {
    const expression = `(${work})(...${JSON.stringify(args)})`
    const { result, error } = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    const problem = error?.message ?? result?.exceptionDetails?.exception?.description
    if (problem) throw new Error(problem)
    return result!.result.value as Awaited<T>
  }

  async see(text: string): Promise<void> {
    const shown = new Set<string>()
    await until(async () => {
      const now = await this.run(() => document.body.innerText)
      shown.add(now)
      return now.includes(text)
    }, `“${text}”`).catch((error: Error) => {
      throw new Error(`${error.message}, but it showed ${JSON.stringify([...shown])}`)
    })
  }

  /** Whether it is there, takes up room and can be seen. */
  shows(selector: string): Promise<boolean> {
    return this.run((selector) => {
      const element = document.querySelector<HTMLElement>(selector)
      return Boolean(element?.offsetWidth && element.checkVisibility({ visibilityProperty: true }))
    }, selector)
  }

  /** A button, a switch or a link, by its label or the first line of its text. */
  async press(name: string): Promise<void> {
    await until(
      () =>
        this.run((name) => {
          const all = [...document.querySelectorAll<HTMLElement>("button:enabled, a, summary, label.row")]
          const found = all.find((element) => (element.ariaLabel ?? element.innerText.trim().split("\n")[0]) === name)
          found?.click()
          return Boolean(found)
        }, name),
      `a button “${name}”`,
    )
  }

  /** One of a few. */
  async choose(name: string): Promise<void> {
    await until(
      () =>
        this.run((name) => {
          const all = [...document.querySelectorAll<HTMLElement>("label.option")]
          const found = all.find((element) => element.innerText.trim().split("\n")[0] === name)
          found?.click()
          return Boolean(found)
        }, name),
      `an option “${name}”`,
    )
  }

  /** What someone types in the field with this label. */
  async fill(label: string, text: string): Promise<void> {
    await until(
      () =>
        this.run((name) => {
          const label = [...document.querySelectorAll("label")].find(({ innerText }) => innerText.trim() === name)
          const field = label?.control as HTMLInputElement | null | undefined
          field?.focus()
          field?.select()
          return Boolean(field)
        }, label),
      `a field “${label}”`,
    )
    await this.send("Input.insertText", { text })
  }

  close = () => this.run(() => window.close())
}
