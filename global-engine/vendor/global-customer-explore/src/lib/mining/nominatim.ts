let nominatimChain: Promise<void> = Promise.resolve()

export function paceNominatim<T>(task: () => Promise<T>): Promise<T> {
  const run = nominatimChain.then(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1100))
    return task()
  })
  nominatimChain = run.then(() => undefined).catch(() => undefined)
  return run
}
