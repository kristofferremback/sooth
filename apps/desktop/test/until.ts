type Truthy<T> = Exclude<T, null | undefined | false | "" | 0>

export async function until<T>(check: () => T | Promise<T>, what: string, withinMs = 8_000): Promise<Truthy<T>> {
  const deadline = Date.now() + withinMs
  for (;;) {
    const value = await check()
    if (value) return value as Truthy<T>
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await Bun.sleep(30)
  }
}
