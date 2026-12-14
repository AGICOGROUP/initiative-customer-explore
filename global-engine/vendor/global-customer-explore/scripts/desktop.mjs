import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import net from "node:net"
import { setTimeout as delay } from "node:timers/promises"

const port = 3847
const url = `http://127.0.0.1:${port}`

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", shell: true })
    child.on("exit", (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} ${args.join(" ")} exited ${code}`))
    })
  })
}

function portOpen() {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1")
    socket.once("connect", () => {
      socket.end()
      resolve(true)
    })
    socket.once("error", () => resolve(false))
  })
}

function openWindow() {
  if (process.platform === "win32") {
    const command = `start "" msedge --app=${url}`
    const child = spawn("cmd", ["/c", command], { detached: true, stdio: "ignore", windowsHide: true })
    child.on("error", () => {
      spawn("cmd", ["/c", `start "" ${url}`], { detached: true, stdio: "ignore", windowsHide: true })
    })
    child.unref()
    return
  }
  const opener = process.platform === "darwin" ? "open" : "xdg-open"
  spawn(opener, [url], { detached: true, stdio: "ignore" }).unref()
}

if (!existsSync("node_modules")) {
  console.log("正在安装依赖…")
  await run("npm", ["install"])
}

if (!existsSync(".next")) {
  console.log("正在构建环球拓客…")
  await run("npm", ["run", "build"])
}

const server = spawn("npm", ["run", "start"], { stdio: "inherit", shell: true })
let opened = false
for (let attempt = 0; attempt < 40; attempt += 1) {
  await delay(500)
  if (await portOpen()) {
    openWindow()
    opened = true
    break
  }
}
if (!opened) console.log(`服务尚未就绪。启动后请在浏览器打开 ${url}`)

function shutdown() {
  server.kill("SIGTERM")
  process.exit(0)
}
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)
server.on("exit", (code) => process.exit(code ?? 0))
