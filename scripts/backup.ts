import "dotenv/config";
// 由在线服务执行一致性快照，避免第二个进程同时打开嵌入式数据库。
const port = process.env.PORT || 3100;
let cookie = "";
if (process.env.APP_PASSWORD) {
  const login = await fetch(`http://127.0.0.1:${port}/api/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: process.env.APP_PASSWORD }),
  });
  cookie = login.headers.get("set-cookie")?.split(";")[0] || "";
}
const response = await fetch(`http://127.0.0.1:${port}/api/backup`, {
  method: "POST",
  headers: { Cookie: cookie },
});
if (!response.ok) throw Error(await response.text());
console.log(await response.json());
