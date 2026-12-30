/** The part of an HTTP server that stopping needs. */
type Closable = { close(done: (error?: Error) => void): unknown; closeIdleConnections?: () => void }

/**
 * A deploy or restart sends SIGTERM. A payment takes a few seconds to land, so what has started is finished
 * (and no new request accepted) before the process goes: otherwise a payment could go through on Stellar
 * without being recorded, and the agent would be told it failed. compose.yml allows 80 seconds for this.
 */
export function stopGracefully(server: Closable, close: () => Promise<void>, exit: (code: number) => void, limitMs = 75_000) {
  let stopping = false
  return (signal: string) => {
    if (stopping) return
    stopping = true
    console.log(`${signal}: finishing requests in progress…`)
    setTimeout(() => exit(1), limitMs).unref()
    // nginx keeps its connections open between requests; close each as soon as it has nothing in progress.
    const idle = setInterval(() => server.closeIdleConnections?.(), 50)
    server.close(async () => {
      clearInterval(idle)
      await close().catch(() => undefined)
      console.log('Stopped cleanly')
      exit(0)
    })
  }
}
