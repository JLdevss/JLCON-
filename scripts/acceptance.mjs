// Starts four real, quota-consuming sessions only on explicit opt-in.
// Only the generated mission and the four fixed assignments reach the provider.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startDaemon, SAMPLE_SEED, SAMPLE_ROLES, addWorktree, mergeInto, verificationSpec } from '../dist/daemon.mjs';
if (!process.argv.includes('--use-codex')) throw Error('Confirme o uso da cota com --use-codex.');
const home = fs.mkdtempSync(path.join(process.env.JLCON_PROOF_DIR || os.tmpdir(), 'jlcon-ia-'));
console.log('Prova em', home);
const d = await startDaemon({ home });
const client = new Client({name:'jlcon-acceptance', version:'1'});
const env = { ...process.env, JLCON_HOME:home, JLCON_CLIENT:'mcp:acceptance' };
for (const k of ['JLCON_URL','JLCON_TOKEN_FILE','JLCON_TOKEN']) delete env[k];
const cli = async (...args) => JSON.parse((await promisify(execFile)(process.execPath, [path.resolve('dist/jlcon.mjs'), ...args, '--json'], {env:{...env,JLCON_CLIENT:'cli:acceptance'},windowsHide:true,encoding:'utf8',timeout:20000})).stdout);
const call = async (name,args) => {
  const r = await client.callTool({name,arguments:args});
  if (r.isError) throw Error(r.content[0].text);
  return JSON.parse(r.content[0].text);
};
const owner={role:'owner',name:'acceptance'};
try {
  await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('dist/mcp.mjs')],env:{JLCON_HOME:home,JLCON_CLIENT:'mcp:acceptance'}}));
  const mission=await d.svc.createMission(owner,{title:'Formulário de contato local',goal:'Implementar, revisar, testar e documentar um formulário local. Nenhum envio de dados.',floor:'Laboratório',seed:SAMPLE_SEED,testCommand:['node','--test'],limits:{maxParallelSessions:4,maxTasks:4}});
  for (const role of SAMPLE_ROLES) {
    const {story,avatar,...profile}=role.agent;
    const a=await call('create_agent',{...profile,provider:'codex-cli',floor:'Laboratório',tools:['fs.write','shell','jlcon.read']});
    await call('edit_agent',{id:a.id,story,avatar});
    const seen=await cli('agent','show',a.id);
    if(seen.avatar!==avatar||seen.story!==story||seen.id!==a.id) throw Error('Perfil divergente');
    await cli('task','assign','--mission',mission.id,'--agent',a.id,'--title',role.title,'--prompt',role.prompt+' Contrato dos campos: nome, email, mensagem, aceite (booleano). Trabalhe sem internet, sem delegar e sem commit. Use apenas ferramentas locais na cópia atual. Salve os arquivos pedidos. Responda com uma frase curta.');
  }
  await cli('mission','start',mission.id);
  let last='';
  const until=Date.now()+300000;
  while(mission.status==='running'){
    const now=d.svc.state.tasks.map(t=>t.status).join(' ');
    if(last!==now) console.log(last=now);
    if(Date.now()>until){d.svc.cancelMission(owner,mission.id);break;}
    await new Promise(r=>setTimeout(r,450));
  }
  const events=d.svc.store.events({missionId:mission.id,limit:10000});
  const sessions=d.svc.state.sessions.map(s=>{
    const t=d.svc.task(s.taskId);
    const es=events.filter(e=>e.sessionId===s.id);
    return {agent:d.svc.agent(t.agentId).name,role:d.svc.agent(t.agentId).role,provider:s.provider,simulated:s.simulated,session:s.id,providerSession:s.providerSessionId,pid:s.pid,started:es.find(e=>e.action==='process')?.ts,finished:es.findLast(e=>e.kind==='action'||e.kind==='artifact')?.ts,ended:s.endedAt,status:t.status,error:t.error,commit:t.result?.commit,files:t.result?.files,usage:t.result?.usage};
  });
  const commonMs=Math.min(...sessions.map(s=>Date.parse(s.finished)))-Math.max(...sessions.map(s=>Date.parse(s.started)));
  const branches=d.svc.state.tasks.filter(t=>t.result?.commit).map(t=>t.result.branch);
  const proof={mission:mission.id,platform:process.platform,createdVia:'MCP SDK',assignedVia:'jlcon CLI',sessions,commonMs,passed:false};
  if (branches.length===4) {
    const joint=path.join(home,'verificacao');
    await addWorktree(mission.repoPath,joint,'verificacao');
    const merged=await mergeInto(joint,branches);
    proof.conflict=merged.conflict;
    if (!merged.conflict) {
      const spec=verificationSpec(joint,['node','--test']);
      const result=await promisify(execFile)(spec.command,spec.args,{cwd:joint,env:spec.env,windowsHide:true,timeout:30000}).catch(e=>({error:e.message,stdout:e.stdout,stderr:e.stderr}));
      fs.writeFileSync(path.join(home,'testes.txt'),String(result.stdout)+String(result.stderr));
      proof.tests=Number(/# tests (\d+)/.exec(result.stdout)?.[1] || 0);
      proof.passed=!result.error && proof.tests>0 && commonMs>0 && sessions.length===4 && sessions.every(s=>s.status==='done' && !s.simulated && s.providerSession && s.pid && s.files.length>0) && new Set(sessions.map(s=>s.providerSession)).size===4 && new Set(sessions.map(s=>s.pid)).size===4;
    }
  }
  fs.writeFileSync(path.join(home,'prova.json'),JSON.stringify(proof,null,2));
  console.log(JSON.stringify(proof,null,2));
  if (!proof.passed) process.exitCode=1;
} finally {await client.close();await d.close();}

