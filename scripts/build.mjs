import { build } from 'esbuild';
import fs from 'node:fs';

const banner = { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" };
const node = { bundle: true, platform: 'node', target: 'node22', format: 'esm', banner, logLevel: 'warning' };

await Promise.all([
  build({ ...node, entryPoints: { 'scan-worker': 'src/adapters/scan-worker.ts' }, outdir: 'dist', outExtension: { '.js': '.mjs' } }),
  build({ ...node, entryPoints: { daemon: 'src/daemon/main.ts' }, outdir: 'dist', outExtension: { '.js': '.mjs' } }),
  build({ ...node, entryPoints: { jlcon: 'src/cli/jlcon.ts' }, outdir: 'dist', outExtension: { '.js': '.mjs' }, banner: { js: '#!/usr/bin/env node\n' + banner.js } }),
  build({ ...node, define: { JLCON_BUILD_VERSION: JSON.stringify(JSON.parse(fs.readFileSync('package.json', 'utf8')).version) }, entryPoints: { mcp: 'src/mcp/server.ts' }, outdir: 'dist', outExtension: { '.js': '.mjs' } }),
  build({ ...node, entryPoints: { web: 'src/web/launch.ts' }, outdir: 'dist', outExtension: { '.js': '.mjs' } }),
  build({ ...node, entryPoints: { 'scripted-agent': 'src/adapters/scripted-agent.ts' }, outdir: 'dist', outExtension: { '.js': '.mjs' } }),
  build({ bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'], entryPoints: { 'voice-worker': 'src/electron/voice-worker.cjs', main: 'src/electron/main.ts', preload: 'src/electron/preload.ts' }, outdir: 'dist', outExtension: { '.js': '.cjs' }, logLevel: 'warning' }),
  build({ bundle: true, platform: 'browser', target: 'chrome130', format: 'iife', entryPoints: { renderer: 'src/renderer/app.ts' }, outdir: 'dist', logLevel: 'warning' }),
]);
for (const f of ['index.html', 'styles.css', 'jl-mark.svg', 'jl-mark.png', 'jl-con-sign.png', 'jl-mascot.png']) fs.copyFileSync(`src/renderer/${f}`, `dist/${f}`);
fs.appendFileSync('dist/styles.css', '\n' + fs.readFileSync('src/renderer/glass.css', 'utf8'));
console.log('build ok');
