import "dotenv/config";
import { agent } from "../src/agent";
import { discoveryAgentSchema } from "../src/domain";
const result = await agent(
  "技术验证：用公开网页查找一家巴西中小型水泥生产企业。仅返回1家，包含官网、匹配证据、实际搜索词与覆盖范围。location 用字符串，未知填空字符串；没有项目 lead 填 null。不发送任何信息。",
  discoveryAgentSchema,
  AbortSignal.timeout(180000),
  async (k, m) => console.log(k, m),
  { thread: null, requireSearch: true },
);
console.log(JSON.stringify(result, null, 2));
