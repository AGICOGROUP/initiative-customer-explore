import { createServer } from "node:net";

export const desktopCoreLockPort = 39118;

// Shared by the local runner and the reset handler. The OS releases the lock
// when either process exits, including during shutdown.
export async function lockWorkbenchCore(port: number) {
  const lock = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    lock.once("error", reject);
    lock.listen({ host: "127.0.0.1", port, exclusive: true }, resolve);
  });
  return () => new Promise<void>((resolve, reject) =>
    lock.close(error => error ? reject(error) : resolve()));
}
