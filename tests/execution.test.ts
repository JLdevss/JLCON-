import { expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cliTuning, executionOptions } from '../src/core/execution.js';
import { explainMission } from '../src/core/manager-input.js';
import { codexModels } from '../src/adapters/model-catalog.js';
import type { Task } from '../src/core/types.js';

it('usa argumentos separados das CLIs e impede combinações inválidas', () => {
  expect(cliTuning('codex-cli',{effort:'ultra',speed:'fast'})).toEqual(['-c','model_reasoning_effort="ultra"','-c','service_tier="fast"']);
  expect(cliTuning('codex-cli',{speed:'normal'})).toEqual([]);
  expect(cliTuning('claude-code',{effort:'max',speed:'normal'})).toEqual(['--effort','max','--settings','{"fastMode":false}']);
  expect(cliTuning('claude-code',{speed:'fast'})).toEqual(['--settings','{"fastMode":true}']);
  expect(()=>executionOptions('gemini-cli',{speed:'fast'})).toThrow();
  expect(()=>executionOptions('claude-code',{effort:'ultra'})).toThrow();
  expect(()=>executionOptions('codex-cli',{model:'--exec'})).toThrow();
  expect(executionOptions('gemini-cli',{model:'flash'})).toEqual({model:'flash'});
});
it('filtra o catálogo de modelos sem expor arquivos ou metadados privados',()=>{
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'jl-models-'));
  try {
    expect(codexModels(home)).toEqual([]);
    fs.writeFileSync(path.join(home,'models_cache.json'),JSON.stringify({models:[
      {slug:'abc',visibility:'list',other:'privado',supported_reasoning_levels:[{effort:'minimal'},{effort:'ultra'}],additional_speed_tiers:['fast']},
      {slug:'internal',visibility:'hide'}]}));
    expect(codexModels(home)).toEqual([{id:'abc',levels:['minimal','ultra'],fast:true}]);
  } finally { fs.rmSync(home,{recursive:true}); }
});
it('explica a falha de permissão do relatório antigo',()=>{
  const task = {status:'failed',role:'implementacao',error:'sem gravar',result:{summary:'O Deskcrew exige aprovação para controlar o navegador'}} as Task;
  expect(explainMission([task],[])).toContain('classificado como criação de arquivos');
});
