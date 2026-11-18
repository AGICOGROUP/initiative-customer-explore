import {triggerWorkspaceAgent} from './workspace-agent-trigger.mjs';
// Controlled first connection probe. Input must be an existing, isolated Site run;
// this script never creates one or reads local model/login credentials.
if (process.argv.includes('--check')) {
  console.log(JSON.stringify({configured: Boolean(process.env.AGICO_AGENT_CHANNEL && process.env.AGICO_AGENT_ACCESS_TOKEN),
    channelConfigured: Boolean(process.env.AGICO_AGENT_CHANNEL), tokenConfigured: Boolean(process.env.AGICO_AGENT_ACCESS_TOKEN),
    modelApiRequired: false}));
} else {
  if (!process.argv.includes('--send')) throw Error('只读检查用 --check；实际触发必须显式 --send 并从 stdin 提供已保存的隔离任务');
  const parts=[];let length=0;
  for await(const chunk of process.stdin){length+=chunk.length;if(length>60000)throw Error('验证任务过大');parts.push(chunk);}
  const task=JSON.parse(Buffer.concat(parts).toString('utf8'));
  const result=await triggerWorkspaceAgent({channel:process.env.AGICO_AGENT_CHANNEL,token:process.env.AGICO_AGENT_ACCESS_TOKEN},task);
  console.log(JSON.stringify(result));
  if(result.state!=='accepted')process.exitCode=2;
}
