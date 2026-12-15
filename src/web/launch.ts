// `npm run web [-- --brave]`: runs the JL CON daemon and serves the same UI to a local browser at
// http://127.0.0.1:<port>/ui/, paired through a single-use link. Use it instead of the Electron app, not alongside it.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startDaemon } from '../daemon/main.js';
import { jlconHome } from '../core/store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const port = argv.includes('--port') ? Number(argv[argv.indexOf('--port') + 1]) : 0;

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Brave's own install locations (no shell, no PATH lookup of arbitrary names). */
function locateBrave(): string | undefined {
  const cands =
    process.platform === 'win32'
      ? [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).map((b) => path.join(b!, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'))
      : process.platform === 'darwin'
        ? ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser']
        : ['/usr/bin/brave-browser', '/usr/bin/brave', '/snap/bin/brave'];
  return cands.find((c) => fs.existsSync(c));
}

const info = path.join(jlconHome(), 'daemon.json');
try {
  const cur = JSON.parse(fs.readFileSync(info, 'utf8'));
  if (cur.pid && alive(cur.pid)) {
    console.error(`Já existe um daemon da JL CON rodando (pid ${cur.pid}, ${cur.url}). Feche o app antes de usar o modo web.`);
    process.exit(1);
  }
} catch {
  /* none running */
}

const d = await startDaemon({ port, web: { dir: here } });
console.log(`JL CON no navegador — abra este link (uso único, vale 5 min):\n  ${d.pairUrl}`);
if (argv.includes('--brave')) {
  const brave = locateBrave();
  if (brave) {
    spawn(brave, [d.pairUrl!], { detached: true, stdio: 'ignore', shell: false }).unref();
    console.log(`Abrindo no Brave (${brave}).`);
  } else console.log('Brave não encontrado nos locais padrão; abra o link manualmente.');
}
const stop = () => d.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
