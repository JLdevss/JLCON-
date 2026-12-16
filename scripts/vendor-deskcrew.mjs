// Puts the Deskcrew build that JL CON ships into vendor/deskcrew/ before electron-builder packs the app.
// Deskcrew (https://github.com/acus9345/deskcrew) is MIT-licensed; its LICENSE travels with the binary.
//
// Nothing is downloaded here. The release zip must already be on disk:
//   DESKCREW_ZIP=<path to deskcrew-x86_64-pc-windows-msvc.zip>   (default: ~/Downloads/<same name>)
// The zip and the exe are checked against pinned SHA-256 hashes, so only the exact version the
// adapter was verified against (0.1.37) is packed. Extraction uses Windows' own tar.exe, with
// separate arguments and no shell.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '0.1.37';
const ZIP_NAME = 'deskcrew-x86_64-pc-windows-msvc.zip';
const ZIP_SHA256 = '96f6b288527b8544c90df757577a74d90fa496b35087326bf92207ed4d3a7305';
const EXE_SHA256 = '628b1445c4ed995454f3690cae1839d29b977f86a7853a94a22db5c8bc054850';
const RELEASES = 'https://github.com/acus9345/deskcrew/releases';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'vendor', 'deskcrew');
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const fail = (msg) => {
  console.error(`vendor-deskcrew: ${msg}`);
  process.exit(1);
};

if (process.platform !== 'win32') fail('o pacote com Deskcrew só é gerado no Windows (x64).');

// Already in place and intact: nothing to do.
if (fs.existsSync(path.join(out, 'deskcrew.exe')) && sha(path.join(out, 'deskcrew.exe')) === EXE_SHA256 && fs.existsSync(path.join(out, 'LICENSE'))) {
  console.log(`vendor-deskcrew: Deskcrew ${VERSION} já está em vendor/deskcrew`);
  process.exit(0);
}

const zip = process.env.DESKCREW_ZIP || path.join(os.homedir(), 'Downloads', ZIP_NAME);
if (!fs.existsSync(zip)) fail(`não achei ${zip}. Baixe ${ZIP_NAME} (Deskcrew ${VERSION}) em ${RELEASES} e defina DESKCREW_ZIP.`);
const got = sha(zip);
if (got !== ZIP_SHA256) fail(`o zip ${zip} não é o Deskcrew ${VERSION} conferido (sha256 ${got}). Nada foi copiado.`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-deskcrew-'));
let error;
try {
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(tar, ['-xf', zip, '-C', tmp, 'deskcrew.exe', 'LICENSE'], { stdio: 'inherit', windowsHide: true, shell: false });
  const exe = path.join(tmp, 'deskcrew.exe');
  // throw (not process.exit) so the finally below always removes the unverified extraction
  if (sha(exe) !== EXE_SHA256) throw new Error('deskcrew.exe dentro do zip não confere com o hash fixado. Nada foi copiado.');
  if (!fs.readFileSync(path.join(tmp, 'LICENSE'), 'utf8').startsWith('MIT License')) throw new Error('LICENSE do Deskcrew inesperada. Nada foi copiado.');
  // Preserve unrelated local files. The package includes only the three named assets.
  fs.mkdirSync(out, { recursive: true });
  fs.copyFileSync(exe, path.join(out, 'deskcrew.exe'));
  fs.copyFileSync(path.join(tmp, 'LICENSE'), path.join(out, 'LICENSE'));
  fs.writeFileSync(
    path.join(out, 'SOBRE.txt'),
    `Deskcrew ${VERSION} — ${RELEASES}\r\nLicença MIT (arquivo LICENSE ao lado).\r\n` +
      `Incluído na JL CON só para o controle de janelas que você autorizar por missão. O controle começa negado.\r\n` +
      `A JL CON não roda "deskcrew setup" e não altera a configuração das suas outras IAs.\r\n`,
  );
  console.log(`vendor-deskcrew: Deskcrew ${VERSION} copiado para vendor/deskcrew (sha256 conferido)`);
} catch (err) {
  error = err;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (error) fail(error instanceof Error ? error.message : String(error));
