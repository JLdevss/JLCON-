// Local Windows proof. A deterministic MCP client replaces only the language model.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startDaemon } from '../dist/daemon.mjs';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') throw new Error('Windows only');
const home = fs.mkdtempSync(path.join(os.tmpdir(),'jl-mcp-proof-'));
const num = process.pid;
const result = path.join(home,'window-'+num+'.json');
const script = fileURLToPath(new URL('./proof-window.ps1',import.meta.url));
const win = spawn('pwsh.exe',['-NoProfile','-STA','-File',script,'-N',String(num),'-Out',home],{windowsHide:false,stdio:'inherit'});
const owner = {role:'owner',name:'jlcon-proof'};
const until = async condition => {
  for (let i=0;i<450;i++) { if (condition()) return; await sleep(100); }
  throw new Error('Timed out in isolated proof');
};
let daemon;
try {
  await until(()=>{if (win.exitCode !== null) throw new Error('Janela de teste não iniciou'); return fs.existsSync(result);});
  await sleep(800);
  daemon = await startDaemon({home});
  const {svc,manager} = daemon;
  let calls = 0;
  svc.configure({adapters:{'codex-cli':{id:'codex-cli',simulated:false,async run(ctx) {
    ++calls;
    assert.equal(ctx.fullAccess,true);
    const client = new Client({name:'jlcon-proof',version:'1.0.0'});
    try {
      await client.connect(new StdioClientTransport({...ctx.jlconMcp,env:{...process.env,...ctx.jlconMcp.env}}));
      const cmd = await client.callTool({name:'desktop_act',arguments:{command:'run',args:['cmd.exe /d /c echo JL-CON-CMD-OK','--ms','5000']}});
      assert.ok(!cmd.isError,cmd.content[0].text);
      assert.match(JSON.parse(cmd.content[0].text).reply,/JL-CON-CMD-OK/);
      const answer = await client.callTool({name:'desktop_act',arguments:{command:'click',window:'JLCON Prova '+num,args:['Agente '+num+' clicar']}});
      assert.ok(!answer.isError,answer.content[0].text);
      assert.ok(JSON.parse(answer.content[0].text).ok,answer.content[0].text);
      return {exitCode:0,summary:'Clique via MCP na janela de teste.'};
    } finally { await client.close(); }
  }}}});
  svc.setAutonomy(owner,true);
  const {mission,tasks} = await manager.handle(owner,{text:'use o deskrew e clique no botão de prova',executor:'codex-cli'});
  assert.equal(tasks.length,1);
  assert.equal(tasks[0].role,'desktop');
  await until(()=>svc.state.grants.length>0);
  assert.equal(calls,0);
  const grant=svc.state.grants[0];
  assert.equal(grant.status,'pending');
  svc.decideDesk(owner,grant.id,'granted');
  await until(()=>['failed','done'].includes(mission.status));
  assert.equal(mission.status,'done',tasks[0].error);
  assert.equal(calls,1);
  const state = JSON.parse(fs.readFileSync(result,'utf8').replace(/^\uFEFF/,''));
  assert.equal(state.clicks,1);
  assert.deepEqual(tasks[0].result.files,[]);
  console.log('PASS · approval → desktop_act via MCP → CMD echo → one real click → no files · deterministic client');
} finally {
  await daemon?.close();
  win.kill();
}
