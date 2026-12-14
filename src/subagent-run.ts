import { open, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { policyRejection } from "./agent-policy";

// Native open results name the URL that actually returned page content, which
// can differ from requested actions and search snippets in the same batch.
export function observedNativeOpenUrls(item: {
  type?: string; kind?: string; action?: {type?: string};
  results?: Array<{type?: string; ref_id?: string; url?: string; title?: string; snippet?: string}>;
}) {
  if (!["WebSearch", "Extension"].includes(item.type ?? "") ||
      !["openPage","findInPage","other"].includes(item.action?.type ?? "")) return [];
  return [...new Set((item.results ?? []).flatMap(result =>
    result.type === "text_result" && /^(?:turn\d+)?view\d+$/u.test(result.ref_id ?? "") &&
    typeof result.url === "string" && /^https?:\/\//u.test(result.url) &&
    !/internal error|access denied|not accessible|forbidden/iu.test(result.title ?? "") &&
    /^Total (?:lines|pages):\s*[1-9]\d*/iu.test(result.snippet ?? "") ? [result.url] : [],
  ))];
}

export const companyCheckpointPrefix = "AGICO_CONTACT_CHECKPOINT\n";

type TrackEvent = (kind: string, message: string, data: unknown) => void;

export function parseSubagentResult(message: string): unknown {
  const value = message
    .trim()
    .replace(/^\`\`\`(?:json)?\s*([\s\S]+?)\s*\`\`\`$/i, "$1");
  // Preserve quoted text while tolerating trailing commas and literal line breaks.
  return JSON.parse(
    value.replace(/"(?:\\[\s\S]|[^"\\])*"|,(?=\s*[}\]])/g, (part) =>
      part === "," ? "" : part.replace(/[\u0000-\u001f]/gu, character => JSON.stringify(character).slice(1, -1)),
    ),
  );
}

// The CLI's JSON output follows the parent. Native child searches and the
// parent-child link are in the child's session log.
export function trackSubagent(
  started: Date,
  record: TrackEvent,
  sessions = path.join(
    process.env.CODEX_HOME || path.join(homedir(), ".codex"),
    "sessions",
  ),
  expected?: { model: string; effort: string },
  filtered = false,
  maxChildren?: number,
) {
  const checked = new Set<string>();
  const children = new Map<
    string,
    {
      read: number;
      searches: number;
      result?: string;
      configurationVerified?: boolean;
      agentId: string;
      evidence: unknown[];
    }
  >();
  const floor = new Date(started.getTime() - 5000);
  let parent: string | undefined;
  let checkpoint: unknown;
  return {
    setParent(id: string) {
      parent = id;
    },
    async poll() {
      if (!parent) return;
      const cursor = new Date(
        floor.getFullYear(),
        floor.getMonth(),
        floor.getDate(),
      );
      const now = new Date();
      for (; cursor <= now; cursor.setDate(cursor.getDate() + 1)) {
        const year = String(cursor.getFullYear());
        const month = String(cursor.getMonth() + 1).padStart(2, "0");
        const day = String(cursor.getDate()).padStart(2, "0");
        const folder = path.join(sessions, year, month, day);
        const files = await readdir(folder).catch((error) => {
          if (error.code === "ENOENT") return [];
          throw error;
        });
        for (const file of files) {
          if (!file.startsWith("rollout-") || !file.endsWith(".jsonl"))
            continue;
          const log = path.join(folder, file);
          if (checked.has(log)) continue;
          const timestamp = /^rollout-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d)/.exec(
            file,
          )?.[1];
          if (
            !timestamp ||
            new Date(timestamp.replace(/T(\d\d)-(\d\d)-(\d\d)/, "T$1:$2:$3")) <
              floor
          )
            continue;
          const fd = await open(log, "r").catch((error) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
          });
          if (!fd) continue;
          try {
            const header = Buffer.alloc(64 * 1024);
            const { bytesRead } = await fd.read(header);
            const lineEnd = header.indexOf(10);
            if (lineEnd < 0 || lineEnd >= bytesRead) continue;
            checked.add(log);
            const head = JSON.parse(
              header.subarray(0, lineEnd).toString("utf8"),
            );
            const entry = head.payload;
            const link = entry?.source?.subagent?.thread_spawn;
            if (
              head.type !== "session_meta" ||
              link?.parent_thread_id !== parent
            )
              continue;
            children.set(log, { read: lineEnd + 1, searches: 0, agentId: entry.id, evidence: [] });
            record("subagent", "已派发企业背调子代理", {
              parentThreadId: parent,
              agentId: entry.id,
              agentPath: link.agent_path,
            });
          } finally {
            await fd.close();
          }
        }
      }
      if (children.size > (maxChildren ?? 1)) {
        throw Error(maxChildren ? "背调子代理数超过当前批次上限" : "单家公司背调派发了多个子代理");
      }
      for (const [log, child] of children) {
        const bytes = await readFile(log);
        const end = bytes.lastIndexOf(10) + 1;
        if (end <= child.read) continue;
        const rows = bytes
          .subarray(child.read, end)
          .toString("utf8")
          .trim()
          .split("\n");
        child.read = end;
        for (const line of rows) {
          if (!line.trim()) continue;
          const { type, payload } = JSON.parse(line);
          if (type === "turn_context" && expected) {
            if (
              payload.model !== expected.model ||
              payload.effort !== expected.effort
            )
              throw Error(
                `背调子代理实际配置不符：${payload.model}/${payload.effort}，预期 ${expected.model}/${expected.effort}`,
              );
            if (!child.configurationVerified) {
              child.configurationVerified = true;
              record("subagent_config", "背调子代理配置已核实", expected);
            }
          }
          if (type !== "event_msg") continue;
          if (payload.type === "task_complete" || payload.type === "error") {
            const refusal = policyRejection(payload.error ?? payload);
            if (refusal) throw refusal;
          }
          if (
            payload.type === "task_complete" &&
            typeof payload.last_agent_message === "string"
          )
            child.result = payload.last_agent_message;
          if (payload.type !== "item_completed") continue;
          const item = payload.item;
          if (child.configurationVerified && child.searches &&
              item?.type === "AgentMessage" && item.phase === "commentary") {
            const message = (item.content ?? []).filter((part: { type?: string }) => part.type === "text")
              .map((part: { text: string }) => part.text).join("").trimStart();
            if (message.startsWith(companyCheckpointPrefix)) {
              try { checkpoint = parseSubagentResult(message.slice(companyCheckpointPrefix.length)); }
              catch (error) { if (!(error instanceof SyntaxError)) throw error; }
            }
          }
          const gateway = filtered && item?.type === "McpToolCall" && item.server === "agico_public" &&
            ["search_public", "read_public"].includes(item.tool);
          const publicWeb = !filtered &&
            item?.type === "McpToolCall" &&
            item.server === "codex_apps" &&
            item.tool === "search_service.web_run";
          if (filtered && (item?.type === "WebSearch" || item?.kind === "web.search"))
            throw Error("过滤模式的背调不得使用原生搜索");
          if (
            item?.type === "WebSearch" ||
            item?.kind === "web.search" ||
            publicWeb || gateway
          ) {
            const failed = gateway && item.status !== "completed" || (gateway || publicWeb) &&
              (item.error || item.result?.isError || item.status && item.status !== "completed");
            const success = !failed;
            if (success) child.searches++;
            if (success && maxChildren && Array.isArray(item.results)) child.evidence.push(...item.results);
            record(success ? "search" : "source_tool_error",
              success ? item.query || "子代理网页检索" : "子代理公开资料网关本次调用未完成", {
              action: publicWeb
                ? {
                    type: "publicWeb",
                    urls: (Array.isArray(item.arguments?.open)
                      ? item.arguments.open
                      : []
                    )
                      .map((opening: { ref_id?: string }) => opening.ref_id)
                      .filter(
                        (ref: unknown) =>
                          typeof ref === "string" && /^https?:\/\//.test(ref),
                      ),
                  }
                : item.action,
              openedUrls: success ? observedNativeOpenUrls(item) : [],
              agentId: payload.thread_id,
            });
          }
          if (
            !publicWeb && !gateway &&
            ["CommandExecution", "FileChange", "McpToolCall"].includes(
              item?.type,
            )
          )
            throw Error("背调子代理使用了非授权工具");
        }
      }
    },
    checkpoint: () => checkpoint,
    completed() {
      return [...children.values()].flatMap(child => {
        if (!child.result || !child.searches || (expected && !child.configurationVerified)) return [];
        try {
          return [{ agentId: child.agentId, result: parseSubagentResult(child.result), evidence: child.evidence }];
        } catch {
          return [];
        }
      });
    },
    result(requireSearch: boolean) {
      const [child] = children.values();
      if (!child?.result) throw Error("未收到已完成的原生背调子代理回执");
      if (expected && !child.configurationVerified)
        throw Error("缺少背调子代理的实际模型和推理档位回执");
      if (requireSearch && !child.searches)
        throw Error("未收到背调子代理的网页检索记录");
      return parseSubagentResult(child.result);
    },
  };
}
