// Builds the JL CON icons from the real JL logo (build/jl-logo.jpg, green glass "JL."). No redrawing:
// the whole "JL." is centred on a square black canvas (the logo's own background), then resized.
// electron-builder turns build/icon.png into the .ico.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const S = 700; // square side in logo pixels; the letters span ~x 185..810, y 110..475 of the 952×629 logo
const DX = 350 - 497; // logo x 497 (letters centre) -> canvas centre
const DY = 350 - 315;
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const b64 = fs.readFileSync(path.join(root, 'build', 'jl-logo.jpg')).toString('base64');
  const w = new BrowserWindow({ width: 600, height: 600, show: false, webPreferences: { offscreen: true } });
  await w.loadURL('data:text/html,<body></body>');
  const png = async (size) => {
    const url = await w.webContents.executeJavaScript(`new Promise((ok) => { const i = new Image(); i.onload = () => {
      const c = document.createElement('canvas'); c.width = c.height = ${size}; const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high'; const k = ${size} / ${S};
      // background = the logo's own top-left colour, and the logo's top/bottom edges fade into it (no seam)
      const t = document.createElement('canvas'); t.width = 8; t.height = 8; t.getContext('2d').drawImage(i, 0, 0, 8, 8, 0, 0, 8, 8);
      const [r, gg, b] = t.getContext('2d').getImageData(0, 0, 1, 1).data; const bg = 'rgb(' + r + ',' + gg + ',' + b + ')';
      g.fillStyle = bg; g.fillRect(0, 0, ${size}, ${size});
      const x0 = ${DX} * k, y0 = ${DY} * k, w = i.width * k, h = i.height * k; g.drawImage(i, x0, y0, w, h);
      const f = 60 * k; const edge = (ya, yb) => { const gr = g.createLinearGradient(0, ya, 0, yb); gr.addColorStop(0, bg); gr.addColorStop(1, 'rgba(' + r + ',' + gg + ',' + b + ',0)'); g.fillStyle = gr; g.fillRect(0, Math.min(ya, yb), ${size}, Math.abs(yb - ya)); };
      edge(y0, y0 + f); edge(y0 + h, y0 + h - f);
      ok(c.toDataURL('image/png')); }; i.src = 'data:image/jpeg;base64,${b64}'; })`);
    return Buffer.from(url.split(',')[1], 'base64');
  };
  fs.writeFileSync(path.join(root, 'build', 'icon.png'), await png(512));
  fs.writeFileSync(path.join(root, 'src', 'renderer', 'jl-mark.png'), await png(96));
  console.log('ícones gerados a partir da logo JL');
  app.quit();
});
