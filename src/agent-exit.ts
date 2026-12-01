const startupNoise = /^\S+\s+(?:WARN|ERROR)\s+(?:codex_core::shell_snapshot: Failed to create shell snapshot for powershell:|codex_skills_extension::loader::host: skills scan reached its traversal limit|codex_skills_extension::loader::metadata: ignoring file:\/\/\/.*failed to read openai\.yaml: invalid utf-8 sequence)/u;

export function onlyAgentStartupNoise(stderr: string) {
  return stderr.trim().split(/\r?\n/u).every(line => !line.trim() || startupNoise.test(line));
}

export class AgentProcessExit extends Error {
  constructor(readonly code: number | null, readonly signal: NodeJS.Signals | null, readonly threadId: string) {
    super(`Codex 会话已开始，CLI 在交卷前意外退出（exit=${code ?? "无"}，signal=${signal ?? "无"}）`);
  }
}
