import {afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Manager} from '../src/core/manager.js';
import {Service} from '../src/core/service.js';
import {Store} from '../src/core/store.js';
import {makeRpc} from '../src/daemon/rpc.js';
import {desktopRequest} from '../src/core/manager-input.js';
import type {RunContext} from '../src/adapters/types.js';
import {dictationShortcut} from '../src/electron/dictation.js';
import {exportMission} from '../src/git/export.js';

const owner={role:'owner' as const,name:'teste'};
const op={role:'operator' as const,name:'cli'};
let dir:string,svc:Service,manager:Manager;
const input={executor:'codex-cli' as const,text:'Primeira entrega'};
function start(){
  const run=vi.fn(async (ctx:RunContext)=>{
    const file=path.join(ctx.workdir,'versao.txt');
    if(ctx.agent.id==='chat')return {summary:'Resposta da conversa',exitCode:0};
    if(ctx.task.title==='sinal-falha')return {exitCode:1,summary:'',error:'Falhou'};
    const before=fs.existsSync(file)?fs.readFileSync(file,'utf8'):'';
    fs.writeFileSync(file,before+'X');
    return {summary:'Entreguei '+before+'X',exitCode:0};
  });
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'jl-project-'));
  svc=new Service(new Store(dir),{adapters:{'codex-cli':{id:'codex-cli',simulated:false,run}},tickMs:50});
  manager=new Manager(svc);manager.start();svc.start();
  const a=svc.createAgent(owner,{name:'Ana',role:'Implementação',provider:'codex-cli'});
  return {run,a,rpc:makeRpc(svc,manager)};
}
afterEach(async()=>{if(!manager)return;await manager.stop();await svc.shutdown();fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:150});});
const settled=async()=>vi.waitFor(()=>expect(svc.state.missions[0].status).toMatch(/^(done|failed)$/),{timeout:45000,interval:80});

it('continua um projeto, conserva arquivos e histórico e exporta o resultado',async()=>{
  const {a,run}=start();
  const {mission}=await manager.handle(owner,{...input,agentId:a.id});
  await settled();
  const prev=mission.id;
  expect(mission.status).toBe('done');
  const follow=await manager.handle(owner,{...input,text:'Agora ajuste a versão',projectId:prev});
  await settled();
  expect(svc.state.missions).toHaveLength(1);
  expect(follow.mission.id).toBe(prev);
  expect(follow.tasks[0].result?.summary).toBe('Entreguei XX');
  expect(run.mock.calls[1][0].prompt).toContain('Primeira entrega');
  expect(svc.state.chat.filter(x=>x.from==='owner'&&x.missionId===prev)).toHaveLength(2);
  expect((await exportMission(svc,owner,prev)).files).toContain('versao.txt');
  expect(new Store(dir).state.missions[0].turnStart).toBe(1);
},100000);
it('falhas antigas não impedem a conclusão da nova etapa',async()=>{
  const {a}=start();
  const {mission}=await manager.handle(owner,{...input,text:'sinal-falha',agentId:a.id});
  await settled();
  expect(mission.status).toBe('failed');
  const fallback=await manager.handle(owner,{...input,text:'Tente de outra forma',projectId:mission.id,autoStart:false});
  expect(fallback.tasks[0].status).toBe('queued');
  svc.startMission(owner,mission.id);
  await settled();
  expect(mission.status).toBe('done');
  expect(svc.state.tasks.map(t=>t.status)).toEqual(['failed','done']);
},100000);
it('conversar não cria tarefa, sessão, projeto ou autorização e mantém o contexto',async()=>{
  const {run}=start();
  svc.setAutonomy(owner,true);
  await manager.talk(owner,input);
  await manager.talk(owner,{...input,text:'Qual foi a minha pergunta?'});
  const ctx=run.mock.calls[1][0];
  expect(ctx.prompt).toContain('Resposta da conversa');
  expect(ctx.agent.tools).toEqual([]);
  expect(ctx.jlconMcp).toBeUndefined();
  expect(ctx.fullAccess).toBeFalsy();
  expect(svc.state.missions.length+svc.state.tasks.length+svc.state.sessions.length+svc.state.grants.length).toBe(0);
  expect(fs.existsSync(ctx.workdir)).toBe(false);
  await expect(manager.talk(op,input)).rejects.toThrow();
},60000);
it('só o dono decide na primeira abertura e a opção persiste',async()=>{
  const {rpc}=start();
  expect(await rpc.call(owner,'getSettings',{})).toMatchObject({setupPending:true});
  await expect(rpc.call(op,'finishSetup',{})).rejects.toThrow();
  await rpc.call(owner,'finishSetup',{});
  expect(new Store(dir).state.settings.setupPending).toBe(false);
  expect(svc.autonomy()).toBe(false);
  expect(svc.autoApprove()).toBe(false);
});
it('o atalho do ditado confere o foco e os pedidos de CMD usam o fluxo de autorização',()=>{
  start();
  expect(dictationShortcut(342)).toContain('GetForegroundWindow().ToInt64() -ne 342');
  expect(()=>dictationShortcut(-1)).toThrow();
  expect(desktopRequest('execute no CMD o comando ver')).toBe(true);
});
