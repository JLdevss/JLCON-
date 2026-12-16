import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { ipcSecrets } from '../src/daemon/main.js';
import { sendIpc } from '../src/core/ipc.js';

type Request = { id: string; type: string; name: string };
type Callback = (error: Error | null) => void;
function fixture(send = vi.fn<(r: Request, cb: Callback) => boolean>(() => true)) {
  const peer = Object.assign(new EventEmitter(), { connected: true, send });
  const vault = ipcSecrets(peer as unknown as NodeJS.Process)!;
  return { peer, vault };
}

describe('cofre e encerramento do motor', () => {
  it('não envia nada depois da desconexão', async () => {
    const { peer, vault } = fixture();
    peer.connected = false;
    expect(await vault.has('k')).toBe(false);
    expect(await vault.get('k')).toBeUndefined();
    expect(peer.send).not.toHaveBeenCalled();
  });

  it('resolve todas as consultas pendentes ao fechar, sem aguardar o timeout', async () => {
    const { peer, vault } = fixture();
    const all = Array.from({ length: 20 }, (_, i) => vault.has('k' + i));
    const read = vault.get('k');
    expect(peer.listenerCount('message')).toBe(1);
    peer.connected = false;
    peer.emit('disconnect');
    expect(await Promise.all(all)).toEqual(Array(20).fill(false));
    expect(await read).toBeUndefined();
    expect(peer.listenerCount('message') + peer.listenerCount('disconnect')).toBe(0);
    peer.send.mock.calls[0][1](new Error('late EPIPE'));
  }, 1200);

  it.each(['EPIPE', 'ERR_IPC_CHANNEL_CLOSED'])('tolera %s em corrida com o fechamento', async (code) => {
    const { peer, vault } = fixture();
    peer.send.mockImplementation((_msg, cb) => {
      const e = Object.assign(new Error(code), { code });
      if (code === 'EPIPE') queueMicrotask(() => cb(e));
      else throw e;
      return false;
    });
    expect(await vault.has('k')).toBe(false);
    expect(await vault.get('k')).toBeUndefined();
    expect(peer.listenerCount('message') + peer.listenerCount('disconnect')).toBe(0);
  }, 1200);

  it('associa respostas fora de ordem e ignora pressão no canal', async () => {
    const { peer, vault } = fixture();
    peer.send.mockReturnValue(false);
    const yes = vault.has('k'), value = vault.get('k');
    const [a,b] = peer.send.mock.calls;
    expect(a[0].type).toBe('secret-has');
    expect(b[0].type).toBe('secret-get');
    peer.emit('message', { type: 'secret', id: b[0].id, value: 'test' });
    peer.emit('message', { type: 'secret', id: a[0].id, value: true });
    expect(await yes).toBe(true);
    expect(await value).toBe('test');
    expect(peer.listenerCount('message') + peer.listenerCount('disconnect')).toBe(0);
  });

  it('expira consultas sem resposta e remove os listeners', async () => {
    vi.useFakeTimers();
    try {
      const { peer, vault } = fixture();
      const pending = vault.has('k');
      await vi.advanceTimersByTimeAsync(5000);
      expect(await pending).toBe(false);
      expect(peer.listenerCount('message') + peer.listenerCount('disconnect')).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('o processo pai também evita escrever com o canal fechado', () => {
    const done = vi.fn();
    sendIpc({ connected: false, send: () => { throw new Error('não deve chamar'); } }, { type: 'secret' }, done);
    expect(done).toHaveBeenCalledWith(false);
  });
});

