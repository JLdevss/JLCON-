import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bundledDeskcrewDirs, findBundledDeskcrew, locateDeskcrew } from '../src/adapters/locate.js';

const exe = process.platform === 'win32' ? 'deskcrew.exe' : 'deskcrew';
const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe('Deskcrew incluído na JL CON', () => {
  it('procura vendor/deskcrew ao lado do bundle (dist) e da árvore de código (src)', () => {
    const dirs = bundledDeskcrewDirs().map((d) => d.toLowerCase());
    const repo = path.resolve(__dirname, '..').toLowerCase();
    expect(dirs).toContain(path.join(repo, 'vendor', 'deskcrew'));
  });

  it('acha o executável numa pasta incluída e ignora pastas vazias ou nomes que são pasta', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jl-desk-'));
    const empty = path.join(tmp, 'vazia');
    const fake = path.join(tmp, 'pasta-com-nome');
    const good = path.join(tmp, 'boa');
    fs.mkdirSync(empty);
    fs.mkdirSync(path.join(fake, exe), { recursive: true });
    fs.mkdirSync(good);
    fs.writeFileSync(path.join(good, exe), '');
    expect(findBundledDeskcrew([empty, fake])).toBeUndefined();
    expect(findBundledDeskcrew([empty, fake, good])).toBe(path.join(good, exe));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('JLCON_DESKCREW_PATH continua tendo prioridade', () => {
    process.env.JLCON_DESKCREW_PATH = path.join(os.tmpdir(), 'qualquer', exe);
    expect(locateDeskcrew()?.via).toBe('JLCON_DESKCREW_PATH');
  });

  it('sem variável e sem PATH, usa a cópia incluída quando ela existe', () => {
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
