import "dotenv/config";
import { agent } from "../src/agent";
import { discoverySchema } from "../src/domain";
const result = await agent(
  "技术验证：在印度公开网站查找一家真实商混生产企业，输出官网、匹配理由、实际搜索词与覆盖。仅1家，不发送任何信息。",
  discoverySchema,
  AbortSignal.timeout(180000),
  async (k, m) => console.log(k, m),
);
console.log(JSON.stringify(result, null, 2));
