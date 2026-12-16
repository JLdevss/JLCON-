import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bundledDeskcrewDirs, DESKCREW_EXE_SHA256, findBundledDeskcrew, locateDeskcrew } from '../src/adapters/locate.js';

const exe = process.platform === 'win32' ? 'deskcrew.exe' : 'deskcrew';
const repo = path.resolve(__dirname, '..');
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe('Deskcrew incluído na JL CON', () => {
  it('a partir de dist/ procura só <app>/vendor, nunca a pasta acima do app', () => {
    const app = path.join(os.tmpdir(), 'pai', 'app');
    const dirs = bundledDeskcrewDirs(path.join(app, 'dist')).map((d) => d.toLowerCase());
    expect(dirs).toContain(path.join(app, 'vendor', 'deskcrew').toLowerCase());
    expect(dirs).not.toContain(path.join(app, '..', 'vendor', 'deskcrew').toLowerCase());
    expect(dirs.every((d) => d.startsWith(app.toLowerCase()) || d.includes(`${path.sep}resources${path.sep}`))).toBe(true);
  });

  it('a partir de src/adapters (testes) procura o vendor/ do repositório', () => {
    const dirs = bundledDeskcrewDirs(path.join(repo, 'src', 'adapters')).map((d) => d.toLowerCase());
    expect(dirs).toContain(path.join(repo, 'vendor', 'deskcrew').toLowerCase());
  });

  it('só aceita o executável cujo SHA-256 é o fixado; arquivo plantado ou pasta com o nome é ignorado', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jl-desk-'));
    const planted = path.join(tmp, 'plantado');
    const fakeDir = path.join(tmp, 'pasta-com-nome');
    const good = path.join(tmp, 'boa');
    fs.mkdirSync(planted);
    fs.writeFileSync(path.join(planted, exe), 'outro programa');
    fs.mkdirSync(path.join(fakeDir, exe), { recursive: true });
    fs.mkdirSync(good);
    fs.writeFileSync(path.join(good, exe), 'deskcrew conferido');
    const pinned = sha('deskcrew conferido');
    expect(findBundledDeskcrew([planted, fakeDir], pinned)).toBeUndefined();
    expect(findBundledDeskcrew([planted, fakeDir, good], pinned)).toBe(path.join(good, exe));
    // o hash real nunca aceita um arquivo qualquer
    expect(findBundledDeskcrew([planted, good])).toBeUndefined();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('o hash fixado é o mesmo no código, no script de cópia e na checagem do empacotador', () => {
    for (const f of ['scripts/vendor-deskcrew.mjs', 'scripts/require-deskcrew.cjs']) {
      expect(fs.readFileSync(path.join(repo, f), 'utf8')).toContain(DESKCREW_EXE_SHA256);
    }
  });

  it('JLCON_DESKCREW_PATH continua tendo prioridade', () => {
    process.env.JLCON_DESKCREW_PATH = path.join(os.tmpdir(), 'qualquer', exe);
    expect(locateDeskcrew()?.via).toBe('JLCON_DESKCREW_PATH');
  });

  it('sem variável, usa a cópia incluída quando ela existe e confere', () => {
    delete process.env.JLCON_DESKCREW_PATH;
    const bundled = findBundledDeskcrew();
    const found = locateDeskcrew();
    if (bundled) {
      expect(found?.path).toBe(bundled);
      expect(found?.via).toBe('incluído na JL CON');
      expect(found?.prefixArgs).toEqual([]);
    } else {
      // checkout sem `npm run vendor:deskcrew`: nada incluído, cai no PATH (ou em nada)
      expect(found?.via ?? 'PATH').toBe('PATH');
    }
  });
});
