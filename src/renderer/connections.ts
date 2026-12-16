import type { IntegrationStatus } from '../adapters/types.js';
import type { Inventory } from '../adapters/inventory.js';
import { TEXT_PROVIDERS, providerNames } from '../core/providers.js';
import type { ProviderId } from '../core/types.js';
export type VaultBridge = {set(name:string,value:string):Promise<boolean>;has(name:string):Promise<boolean>;delete(name:string):Promise<boolean>};
type Rpc = <T=unknown>(method: string, params?: unknown)=>Promise<T>;
const CEILING_TOOLS=['fs.write','shell','jlcon.read','jlcon.delegate','jlcon.spawn','desk.request'];
type Mcp = {provider:ProviderId; installed:boolean; managed:boolean; connected:boolean|'unknown';addPreview:string; removePreview:string};
const el = <T extends HTMLElement=HTMLElement>(selector:string) => document.querySelector<T>(selector)!;
const esc = (s:unknown) => String(s??'').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!);
const stateName = (s:IntegrationStatus) => {
  if(s.state==='error') return 'Com erro';
  if(!s.installed) return s.kind==='api'?'Não configurada':'Não encontrada';
  if(s.kind==='api') return 'Chave salva';
  if(s.compatible===false) return 'Incompatível';
  if(s.kind==='system'||s.kind==='desktop') return 'Disponível';
  if(s.authenticated===false) return 'Falta login';
  if(s.authenticated==='unknown') return 'Acesso a verificar';
  return s.state==='compatible'?'Compatível':'Login confirmado';
};

type AutoResult = { scannedDirs:number; truncated:boolean; found:number; applied:{provider:string;path:string}[]; mcp:{provider:string;ok:boolean;skipped?:string;connected?:boolean|'unknown'}[]; at:string };
const LOGIN_CLIS = new Set(['codex-cli','claude-code','gemini-cli','hermes']);

export function mountConnections(rpc:Rpc, notify:(message:string)=>void) {
  const vault = window.jlcon?.vault;
  const target=el('#integrations');
  let list:IntegrationStatus[]=[];
  let busy=false;
  const exec=el<HTMLSelectElement>('#ask-executor');
  let missing='';
  const controls=() => {
    const none = !exec.value || !!exec.selectedOptions[0]?.disabled;
    el<HTMLButtonElement>('#ask-send').disabled = none;
    const text = TEXT_PROVIDERS.has(exec.value);
    el('#executor-note').textContent = none ? (missing || 'Nenhuma IA pronta. Abra Integrações para fazer login ou guardar uma chave.') :
      text ? 'Uma resposta em Markdown, sem acesso a código ou terminal.' :
      exec.value==='mixed' ? 'Distribui tarefas entre CLIs compatíveis com login confirmado. Pode consumir a cota de cada uma.' :
      'A própria IA planeja e executa, com a sua conta. Pode consumir sua cota.';
  };
  exec.addEventListener('change',controls);
  controls();
  target.innerHTML=`<header class="i-header"><div><h1>Integrações</h1><p>Encontre as IAs deste computador e escolha quais podem trabalhar em cada missão.</p></div>
    <button id="i-refresh" class="primary">Buscar novamente</button></header>
    <div id="i-summary" role="status">Procurando ferramentas…</div>
    <div class="i-grid"><section><h2>Ferramentas locais</h2><p class="note">A JL CON verifica a versão e o login quando a ferramenta oferece essa consulta. O acesso e a cota dependem do provedor.</p>
      <div id="i-tools"></div></section>
    <aside><section><h2>Chaves de API</h2><p class="note">${vault?'Conexões de texto com cobrança do provedor. O cofre local guarda a chave e o modelo.':'Abra o aplicativo de desktop para usar o cofre de chaves.'}</p><div id="i-api"></div></section>
    <section><h2>Conectar por MCP</h2><p class="note">Permita que uma CLI crie agentes e missões na JL CON. O controle do desktop ainda depende da sua aprovação.</p>
    <button id="i-mcp">Ver conexões e comandos</button><div id="i-servers"></div></section>
    <section id="i-auto-box" class="hidden"><h2>Aceitar tudo</h2><p class="note">Busca em todos os discos locais, usa as CLIs encontradas e registra a JL CON por MCP em Codex, Claude e Gemini. Antes de mudar a configuração de uma CLI, uma cópia é guardada em ~/.jlcon/backups.</p>
    <div id="i-auto" role="status"></div><div class="i-actions"><button id="i-auto-run" class="small">Rodar de novo</button><button id="i-auto-undo" class="small danger">Desfazer conexões automáticas</button></div></section></aside></div>
    <section class="i-files"><h2>Locais de instalação</h2><p class="note">A busca automática consulta os locais usuais e os atalhos do sistema. A busca ampliada examina nomes nos discos locais, com limite de tempo e profundidade. Nenhum programa encontrado na varredura é aberto automaticamente.</p>
    <div class="i-actions"><button id="i-wide">Buscar nos discos locais</button>${window.jlcon?.pickFolders?'<button id="i-folders">Escolher pastas</button>':''}</div>
    <p id="i-scan" role="status" class="note"></p><div id="i-found"></div></section>`;
  const button = (sel:string, action:()=>Promise<unknown>)=>{
    const b=el<HTMLButtonElement>(sel);
    if (!b) return;
    b.onclick=async()=>{b.disabled=true;try{await action();}catch(e){notify((e as Error).message);}finally{b.disabled=false;}};
  };
  const status = async () => {
    const data = await rpc<IntegrationStatus[]>('integrations');
    list=data;
    const tools=list.filter(s=>s.kind==='cli');
    const existing=tools.filter(s=>s.installed);
    const ready=tools.filter(s=>s.state==='compatible');
    const description=`${existing.length} de ${tools.length} CLIs encontradas · ${ready.length} com login e versão confirmados`;
    el('#i-summary').textContent=description;
    el('#auto-status').textContent=description+'  ›';
    const selectRow=(s:IntegrationStatus)=>`<article class="i-tool" data-provider="${s.provider}"><div class="i-title"><b>${esc(s.label)}</b><span class="state ${s.state}">${stateName(s)}</span></div>
      <div class="i-detail">${esc(s.detail)}</div>
      ${s.path?`<details><summary>${esc(s.version||'Versão não informada')} · Ver caminho</summary><code>${esc(s.path)}</code></details>`:''}
      <div class="i-actions">${s.kind==='cli'&&s.installed&&s.compatible===true&&s.authenticated!==false?`<button class="small" data-use="${s.provider}">Usar ${TEXT_PROVIDERS.has(s.provider)?'para texto':'na missão'}</button>`:''}
      ${s.installed&&LOGIN_CLIS.has(s.provider)&&s.authenticated!==true?`<button class="small${s.authenticated===false?' primary':''}" data-login="${s.provider}">${s.authenticated===false?'Entrar':'Entrar / conferir login'}</button>`:''}
      ${s.provider==='gemini-cli'&&vault?'<button class="small" data-key="gemini-cli">Chave do Gemini CLI</button>':''}</div></article>`;
    el('#i-tools').innerHTML=[...tools,...list.filter(s=>['system','desktop'].includes(s.kind))].map(selectRow).join('');
    el('#i-api').innerHTML = list.filter(s=>s.kind==='api').map(s=>`<div class="i-api-row"><span>${esc(s.label)}<small>${stateName(s)}</small></span>${vault?`<div>${s.installed?`<button class="small" data-use="${s.provider}">Usar</button>`:''} <button class="small" data-key="${s.provider}">${s.installed?'Gerenciar':'Configurar'}</button></div>`:''}</div>`).join('');
    for (const o of exec.options) {
      const s=list.find(s=>s.provider===o.value);
      if (s) {
        o.disabled=!s.installed || s.compatible===false || s.authenticated===false || s.state==='error'&&s.compatible!==true;
        o.textContent=`${s.label}${TEXT_PROVIDERS.has(s.provider)?' · texto':''}${o.disabled?' — '+stateName(s):s.authenticated==='unknown'?' · a verificar':''}`;
      }
      if (o.value==='mixed') o.disabled=ready.length<2;
    }
    // What is missing, in plain words, when nothing can run yet.
    const needLogin=tools.filter(s=>s.installed&&s.authenticated===false).map(s=>s.label);
    const notFound=tools.filter(s=>!s.installed).map(s=>s.label);
    const git=list.find(s=>s.provider==='git');
    missing=[git&&!git.installed?'Git não encontrado (obrigatório).':'', needLogin.length?`Falta login em: ${needLogin.join(', ')} (botão Entrar em Integrações).`:'', !existing.length?`Nenhuma CLI de IA instalada (${notFound.join(', ')}).`:'', 'APIs precisam de chave e modelo no cofre.'].filter(Boolean).join(' ');
    // Keep the owner's choice; only move away from an option that is disabled (or gone).
    if(!exec.value||exec.selectedOptions[0]?.disabled){const first=[...exec.options].find(o=>!o.disabled);exec.value=first?.value??'';}
    controls();
    target.querySelectorAll<HTMLButtonElement>('[data-use]').forEach(b=>b.onclick=()=>{
      exec.value=b.dataset.use!;controls();el<HTMLButtonElement>('[data-tab="building"]').click();el('#ask-text').focus();
    });
    target.querySelectorAll<HTMLButtonElement>('[data-key]').forEach(b=>b.onclick=()=>void keyDialog(b.dataset.key as ProviderId).catch(e=>notify(e.message)));
    target.querySelectorAll<HTMLButtonElement>('[data-login]').forEach(b=>b.onclick=async()=>{
      b.disabled=true;
      try{
        const r=await rpc<{opened:boolean;command:string}>('openLogin',{provider:b.dataset.login});
        notify(r.opened?'Abri o login da própria CLI numa janela de terminal. Termine lá e clique em “Buscar novamente”.':`Rode no terminal: ${r.command} — depois clique em “Buscar novamente”.`);
      }catch(e){notify((e as Error).message);}finally{b.disabled=false;}
    });
  };
  async function keyDialog(id:ProviderId) {
    if(!vault) return;
    const gem=id==='gemini-cli', name=gem?'gemini-api-key':id+'-key';
    const has=await vault.has(name);
    const dialog=document.createElement('dialog');
    dialog.className='i-dialog';
    dialog.innerHTML=`<form autocomplete="off"><h2>${esc(providerNames[id])}</h2><p>${has?'Há uma chave salva. Você pode substituí-la ou removê-la.':'A chave fica criptografada neste computador.'} O provedor pode cobrar pelas chamadas.</p>
      ${gem?'':`<label>Identificador do modelo<input name="model" required maxlength="140" placeholder="Use o ID do provedor" /></label>`}
      <label>Chave de API<input name="secret" required type="password" autocomplete="new-password" minlength="12" maxlength="512" /></label>
      <p class="minus" role="status"></p><div class="i-actions">${has?'<button class="danger" type="button" data-remove>Remover chave</button>':''}<button type="button" data-back>Cancelar</button><button class="primary">Guardar no cofre</button></div></form>`;
    document.body.append(dialog);
    const form=dialog.querySelector('form')!;
    const message=dialog.querySelector('p[role]')!;
    const close=()=>{form.reset();dialog.close();dialog.remove();};
    dialog.oncancel=e=>{e.preventDefault();close();};
    dialog.querySelector<HTMLButtonElement>('[data-back]')!.onclick=close;
    const remove=dialog.querySelector<HTMLButtonElement>('[data-remove]');
    if(remove)remove.onclick=async()=>{
      try{if(!confirm('Remover a chave desta integração do computador?'))return;
        await vault.delete(name);if(!gem)await vault.delete(id+'-model');close();await status();
      }catch{message.textContent='Não foi possível remover a chave.';}
    };
    form.onsubmit=async(e)=>{
      e.preventDefault();
      const input=form.querySelector<HTMLInputElement>('[name=secret]')!;
      const model=form.querySelector<HTMLInputElement>('[name=model]')?.value.trim();
      try {
        if (!gem && !model) throw Error();
        if (model) await vault.set(id+'-model',model);
        await vault.set(name,input.value);
        close();await status();
      }catch{message.textContent='Não foi possível salvar. Confira o modelo, o formato da chave e o cofre do sistema.';}
      finally{input.value='';}
    };
    dialog.showModal();
  }
  const scan=async(scope='auto',folders:string[]=[])=>{
    if(busy)return;
    busy=true;
    el('#i-scan').textContent='Buscando instalações no computador…';
    try{
      const r=await rpc<Inventory>('scanFolders',{scope,folders,refresh:true});
      const candidates=r.found.filter(f=>f.kind!=='shim'||!r.found.some(other=>other.provider===f.provider&&other.usable));
      el('#i-scan').textContent=`${r.scannedDirs.toLocaleString('pt-BR')} pastas examinadas · ${r.skippedDirs} ignoradas · ${r.truncated?'busca parcial, limite alcançado':'busca concluída'}`;
      el('#i-found').innerHTML=candidates.map((f,i)=>`<div class="i-path"><b>${esc(f.label)}</b><code>${esc(f.path)}</code>${f.usable&&!f.detectionOnly?`<button class="small" data-pick="${i}">Usar caminho</button>`:`<span class="note">${f.detectionOnly?'Apenas detecção':'Atalho'}</span>`}</div>`).join('')||'<p>Nenhuma CLI encontrada neste escopo.</p>';
      target.querySelectorAll<HTMLButtonElement>('[data-pick]').forEach(b=>b.onclick=async()=>{
        const f=candidates[Number(b.dataset.pick)];
        if(!confirm(`Usar esta instalação de ${f.label} para as próximas missões? Confirme apenas se conhece a origem deste programa.\n\n${f.path}`))return;
        try{ await rpc('useToolPath',{provider:f.provider,path:f.path}); await status();notify('Caminho atualizado.'); }catch(e){ notify((e as Error).message); }
      });
    }catch(e){el('#i-scan').textContent=(e as Error).message;}
    finally{busy=false;}
  };
  const mcp=async()=>{
    el('#i-servers').textContent='Consultando as CLIs…';
    const data=await rpc<Mcp[]>('mcpStatus');
    const clients=await rpc<{provider:string;tools:string[]|null}[]>('listClients').catch(()=>[]);
    // Teto por IA: o que os agentes criados por ela podem receber. Ela nunca dá mais do que isso.
    const ceiling=(pv:string)=>{
      const c=clients.find(x=>x.provider===pv); if(!c)return '';
      const has=(t:string)=>!c.tools||c.tools.includes(t);
      return `<details><summary>Ferramentas que os agentes desta IA podem receber</summary><div class="tools">${CEILING_TOOLS.map(t=>`<label><input type="checkbox" data-ceil="${pv}" value="${t}" ${has(t)?'checked':''}> ${t}</label>`).join('')}</div><button class="small" data-ceil-save="${pv}">Salvar teto</button></details>`;
    };
    el('#i-servers').innerHTML=data.filter(s=>s.installed).map(s=>{
      const can=s.managed||s.connected===false;
      return `<article class="i-tool"><b>${esc(providerNames[s.provider])}</b> · ${s.connected==='unknown'?'Status desconhecido':s.connected?s.managed?'Registrada':'Registro externo preservado':'Sem registro'}
      ${can?`<details><summary>Ver comando</summary><code>${esc(s.managed?s.removePreview:s.addPreview)}</code></details><button class="small" data-link="${s.provider}">${s.managed?'Revogar acesso':'Conectar MCP'}</button>`:''}${s.managed?ceiling(s.provider):''}</article>`;
    }).join('')||'Nenhuma CLI compatível encontrada.';
    target.querySelectorAll<HTMLButtonElement>('[data-ceil-save]').forEach(b=>b.onclick=async()=>{
      const pv=b.dataset.ceilSave!;
      const tools=[...target.querySelectorAll<HTMLInputElement>(`[data-ceil="${pv}"]`)].filter(i=>i.checked).map(i=>i.value);
      try{ await rpc('setClientTools',{provider:pv,tools:tools.length===CEILING_TOOLS.length?null:tools}); notify('Teto salvo. Agentes já criados por esta IA foram ajustados.'); }catch(e){ notify((e as Error).message); }
    });
    target.querySelectorAll<HTMLButtonElement>('[data-link]').forEach(b=>b.onclick=async()=>{
      const row=data.find(s=>s.provider===b.dataset.link)!;
      if(!confirm((row.managed?'Revogar o acesso da CLI à JL CON?':'Registrar a JL CON na configuração desta CLI? Ela poderá criar agentes, ler entregas e iniciar missões que usam sua cota.')+'\n\n'+(row.managed?row.removePreview:row.addPreview)))return;
      b.disabled=true;
      try{
        const r=await rpc<{ok:boolean;connected:boolean|'unknown'}>(row.managed?'mcpDisconnect':'mcpConnect',{provider:row.provider});
        if(!r.ok||r.connected!==!row.managed)notify('A CLI não confirmou a mudança. Confira o registro.');
        await mcp();
      }catch(e){notify((e as Error).message);}finally{b.disabled=false;}
    });
  };
  let autoOn=false;
  const autoSetup=async(force=false)=>{
    if(!autoOn)return;
    const box=el('#i-auto');
    box.textContent='Aceitar tudo: buscando em todos os discos locais e conectando as CLIs… (pode levar até 2 minutos)';
    try{
      const r=await rpc<AutoResult>('autoSetup',{force});
      const mcp=r.mcp.map(m=>`${providerNames[m.provider as ProviderId]??m.provider}: ${m.ok?'conectada':m.skipped??'falhou'}`).join(' · ')||'nenhuma CLI com MCP encontrada';
      box.innerHTML=`<p>${r.scannedDirs.toLocaleString('pt-BR')} pastas examinadas${r.truncated?' (limite de tempo alcançado)':''} · ${r.found} instalações encontradas.</p>
        <p>${r.applied.length?'Caminhos usados: '+r.applied.map(a=>`<code>${esc(a.path)}</code>`).join(', '):'Nenhum caminho novo precisou ser usado.'}</p><p>MCP — ${esc(mcp)}</p>`;
      await status();
    }catch(e){box.textContent=(e as Error).message;}
  };
  const setAuto=(on:boolean)=>{
    autoOn=on;
    el('#i-auto-box').classList.toggle('hidden',!on);
    if(on)void autoSetup();
  };
  button('#i-auto-run',()=>autoSetup(true));
  button('#i-auto-undo',async()=>{
    if(!confirm('Remover das CLIs as conexões MCP que o Aceitar tudo criou? As cópias da configuração continuam em ~/.jlcon/backups.'))return;
    const r=await rpc<{provider:string;ok:boolean}[]>('autoUndo');
    el('#i-auto').textContent=r.length?`Desfeito: ${r.map(x=>(providerNames[x.provider as ProviderId]??x.provider)+(x.ok?'':' (a CLI não confirmou)')).join(', ')}.`:'Nenhuma conexão automática para desfazer.';
  });
  const refresh=async()=>{
    el('#i-summary').textContent='Conferindo as ferramentas locais…';
    await Promise.all([scan(),status().catch(()=>{el('#auto-status').textContent='Rever integrações ›';el('#i-summary').textContent='Falha ao verificar as ferramentas. Tente novamente.';})]);
  };
  button('#i-refresh',refresh);
  button('#i-wide',()=>scan('full'));
  button('#i-folders',async()=>{const folders=await window.jlcon?.pickFolders?.();if(folders?.length)await scan('folders',folders);});
  button('#i-mcp',mcp);
  el('#auto-status').onclick=()=>el<HTMLButtonElement>('[data-tab="integrations"]').click();
  void refresh();
  return { setAuto };
}

