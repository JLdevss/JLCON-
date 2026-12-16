// OS vault for API keys: Electron safeStorage (DPAPI on Windows, Keychain on macOS, libsecret on Linux).
// Only ciphertext touches disk. The renderer can set/check/delete but never read a value back;
// the daemon can read only allow-listed names, and hands each one to the provider that needs it.
import { safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { jlconHome } from '../core/store.js';
import { vaultKeys } from '../core/providers.js';

export const VAULT_NAMES = new Set(vaultKeys);
const encrypted = () => safeStorage.isEncryptionAvailable() &&
  (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
const file = () => path.join(jlconHome(), 'vault.json');

function load(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    return {};
  }
}
function save(v: Record<string, string>) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = file() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(v), { mode: 0o600 });
  fs.renameSync(tmp, file());
}
function check(name: string) {
  if (!VAULT_NAMES.has(name)) throw new Error(`segredo desconhecido: ${name}`);
}

export const vault = {
  available: encrypted,
  set(name: string, value: string) {
    check(name);
    const v = String(value ?? '').trim();
    if (name.endsWith('-model')) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,139}$/.test(v)) throw new Error('Identificador do modelo inválido.');
    } else if (v.length < 12 || v.length > 512 || /\s/.test(v)) throw new Error('chave inválida (formato inesperado)');
    // Never fall back to plaintext: without the OS vault the key is not stored.
    if (!encrypted()) throw new Error('cofre do sistema indisponível nesta máquina — a chave não foi salva');
    const all = load();
    all[name] = safeStorage.encryptString(v).toString('base64');
    save(all);
  },
  has(name: string) {
    check(name);
    return !!load()[name];
  },
  delete(name: string) {
    check(name);
    const all = load();
    delete all[name];
    save(all);
  },
  get(name: string): string | undefined {
    check(name);
    const c = load()[name];
    if (!c || !encrypted()) return undefined;
    try {
      return safeStorage.decryptString(Buffer.from(c, 'base64'));
    } catch {
      return undefined;
    }
  },
};
