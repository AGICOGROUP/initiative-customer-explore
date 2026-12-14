import {readFileSync} from "node:fs";
import {join} from "node:path";

export async function modelFetch(url: string, init: RequestInit) {
  const key = process.env.GLM_API_KEY;
  const isDeepSeek = url === "https://api.deepseek.com/chat/completions";
  const callGlm = () => fetch("https://open.bigmodel.cn/api/paas/v4/chat/completions", {
    method:"POST", redirect:"error", signal:AbortSignal.timeout(25000),
    headers:{Authorization:"Bearer " + key,"Content-Type":"application/json"},
    body:JSON.stringify({...JSON.parse(String(init.body)),model:"glm-5.3-flashx",reasoning_effort:"low"}),
  });
  if (key && isDeepSeek) {
    let until = 0;
    try {
      until = Number(readFileSync(join(process.env.LOCALAPPDATA || "", "AGICO", "Workbench-secrets", "glm-primary-until"), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (Date.now() < until) return callGlm();
  }
  let response: Response | undefined;
  try {
    response = await fetch(url, {...init, redirect:"error"});
  } catch (error) {
    if (!process.env.GLM_API_KEY || !url.startsWith("https://api.deepseek.com/")) throw error;
  }
  if (!key || url !== "https://api.deepseek.com/chat/completions" || response?.ok ||
      (response && ![401,402,403,429].includes(response.status) && response.status < 500)) {
    if (!response) throw new Error("模型连接失败");
    return response;
  }
  await response?.body?.cancel().catch(() => {});
  return callGlm();
}

