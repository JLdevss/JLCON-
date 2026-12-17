import { it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localRequest, executorSelection } from '../src/core/manager-input.js';
import { Manager } from '../src/core/manager.js';
import { Service } from '../src/core/service.js';
import { Store } from '../src/core/store.js';

const owner = { role: 'owner' as const, name: 'teste' };

it.each(['onde esta o arquivo', 'Cadê o arquivo gerado pelo projeto?', 'onde ta o relatorio e os arquivos',
  'Ver as entregas', 'Cadê os arquivos?', 'cadê o arquivo gereado', 'Onde está o arquivo do site?', 'baixar o zip'])(
  'consulta local de entregas em vez de iniciar uma missão para "%s"', (s) => expect(localRequest(s)).toBe('delivery'));

it.each(['Crie um arquivo de texto', 'ok faça o HTML com CSS', 'Gere um relatório', 'Corrija o site',
  'Mostre como baixar arquivos em JS', 'Quero um pdf', 'sim, crie o formulário'])(
  'mantém pedidos de trabalho como missão para "%s"', (s) => expect(localRequest(s)).toBeUndefined());

it('não usa o provedor para confirmações ou dúvidas sobre entregas e não multiplica chamadas sem cota', async () => {
  const run = vi.fn(async () => ({ exitCode: 1, summary: '', error: 'Your workspace is out of credits. Add credits to continue.' }));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-planning-'));
  const svc = new Service(new Store(home), { adapters: { 'codex-cli': { id: 'codex-cli', simulated: false, run } } });
  const mgr = new Manager(svc);
  try {
    for (const text of ['OK!', 'Sim', 'porque deu erro', 'travou denovo porque', 'por que falhou?', 'Cadê os arquivos?', 'onde ta o relatorio e os arquivos'])
      await expect(mgr.handle(owner, { text, executor: 'codex-cli' })).rejects.toThrow(/missão/i);
    expect(run).not.toHaveBeenCalled();
    await expect(mgr.handle(owner, { text: 'Crie um arquivo', executor: 'codex-cli' })).rejects.toThrow(/cota/i);
    expect(run).toHaveBeenCalledTimes(1);
    expect(svc.state.missions).toHaveLength(0);
    expect(svc.state.tasks).toHaveLength(0);
  } finally {
    await mgr.stop();
    await svc.shutdown();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it('seleciona uma única tarefa de texto no Gemini com login pessoal', async () => {
  const run = vi.fn(async () => ({ exitCode: 0, summary: 'Resposta' }));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-text-'));
  const svc = new Service(new Store(home), { adapters: { 'gemini-cli': { id: 'gemini-cli', simulated: false, run } } });
  const mgr = new Manager(svc);
  try {
    const result = await mgr.handle(owner, { text: 'Resuma o plano', executor: 'gemini-cli', autoStart: false });
    expect(run).not.toHaveBeenCalled();
    expect(result.tasks.map(t=>t.role)).toEqual(['documentacao']);
    expect(result.plan.simulated).toBe(false);
  } finally {
    await mgr.stop();
    await svc.shutdown();
    fs.rmSync(home, { recursive: true, force: true });
  }
});


it('trocas de executor isoladas não viram tarefas de programação', () => {
  expect(executorSelection('OK, use apenas o Codex mesmo.')).toBe('codex-cli');
  expect(executorSelection('use o deepseek tbm')).toBe('api-deepseek');
  expect(executorSelection('ok use a equipe mista tanto o codex quanto o claude')).toBe('mixed');
  expect(executorSelection('Use o Codex para criar uma loja')).toBeUndefined();
});
