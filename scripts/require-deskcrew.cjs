// electron-builder beforePack hook: refuse to pack a Windows build without the Deskcrew JL CON ships.
// Without this, running electron-builder directly (instead of `npm run dist`) would silently produce an
// installer whose app reports "deskcrew não encontrado". Run `npm run vendor:deskcrew` first.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const EXE_SHA256 = '628b1445c4ed995454f3690cae1839d29b977f86a7853a94a22db5c8bc054850';

exports.default = async function requireDeskcrew(context) {
  if (context.electronPlatformName !== 'win32') return;
  const dir = path.join(context.packager.projectDir, 'vendor', 'deskcrew');
  const exe = path.join(dir, 'deskcrew.exe');
  const ok =
    fs.existsSync(exe) &&
    fs.existsSync(path.join(dir, 'LICENSE')) &&
    crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex') === EXE_SHA256;
  if (!ok) throw new Error('vendor/deskcrew ausente ou diferente do Deskcrew 0.1.37 conferido. Rode "npm run vendor:deskcrew" antes de empacotar.');
};
