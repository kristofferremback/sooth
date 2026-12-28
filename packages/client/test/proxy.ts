import type { Socket } from "bun"

interface Side {
  peer: Socket<Side> | null
  waiting: Buffer[]
}

/** A TCP connection to the server that can be cut, refused and frozen. */
export class Proxy {
  refuse = false
  /** Keeps connections open and loses everything on them, like a network that went away. */
  freeze = false
  connections = 0
  private readonly clients = new Set<Socket<Side>>()
  private readonly listener
  readonly url: string

  constructor(target: string, listenOn = 0) {
    const { hostname, port } = new URL(target)
    const forward = (socket: Socket<Side>, data: Buffer) => {
      if (this.freeze) return
      const { peer, waiting } = socket.data
      if (!peer) waiting.push(Buffer.from(data))
      else write(peer, data)
    }
    // Bytes the kernel doesn't take yet wait on the side they are going to.
    const write = (to: Socket<Side>, data: Buffer) => {
      const { waiting } = to.data
      if (waiting.length) return void waiting.push(Buffer.from(data))
      const written = Math.max(to.write(data), 0)
      if (written < data.length) waiting.push(Buffer.from(data.subarray(written)))
    }
    const drain = (socket: Socket<Side>) => {
      for (const data of socket.data.waiting.splice(0)) write(socket, data)
    }
    this.listener = Bun.listen<Side>({
      hostname: "localhost",
      port: listenOn,
      socket: {
        open: async (client) => {
          client.data = { peer: null, waiting: [] }
          if (this.refuse) return void client.terminate()
          this.connections++
          this.clients.add(client)
          const server = await Bun.connect<Side>({
            hostname,
            port: Number(port),
            data: { peer: client, waiting: [] },
            socket: { data: forward, drain, close: () => void client.end() },
          })
          const early = client.data.waiting.splice(0)
          client.data.peer = server
          for (const data of early) write(server, data)
        },
        data: forward,
        drain,
        close: (client) => {
          this.clients.delete(client)
          client.data.peer?.end()
        },
      },
    })
    this.url = `http://localhost:${this.listener.port}`
  }

  cut(): void {
    for (const client of this.clients) client.terminate()
  }

  stop(): void {
    this.listener.stop(true)
  }
}
