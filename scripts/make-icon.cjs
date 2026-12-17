// The master SVG is self-contained. Rebuild app assets, or pass a directory for the full logo kit.
const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require('@resvg/resvg-js');
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'src/renderer/jl-mark.svg'), 'utf8').trim();
const write = (file, data) => fs.writeFileSync(path.join(root, file), data);
function png(svg, size) {
  return new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
}
// A PNG-backed ICO directory. The 256 px entry uses zero in the size fields.
function ico(svg) {
  const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  const frames = sizes.map((size, i) => {
    const frame = png(svg, size);
    const at = 6 + 16 * i;
    head[at] = head[at + 1] = size % 256;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(frame.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += frame.length;
    return frame;
  });
  return Buffer.concat([head, ...frames]);
}
const mark = source.replace(/<g id="plate">[\s\S]*?(?=<g id="monogram")/, '');
if (mark === source) throw Error('Camada do ícone ausente');
// The 3D headquarters' signs: the monogram without its plate, cropped to the letters (transparent around them).
function signPng(svg, size) {
  const r = new Resvg(svg, { fitTo: { mode: 'width', value: size } });
  const box = r.getBBox();
  if (box) r.cropByBBox(box);
  return r.render().asPng();
}
const windows = ico(source);
write('build/icon.ico', windows);
write('build/icon.png', png(source, 1024));
write('src/renderer/jl-mark.png', png(source, 256));
write('src/renderer/jl-con-sign.png', signPng(mark, 640));
write('site/jl-mark.svg', source + '\n');

if (process.argv[2]) {
  const target = path.resolve(process.argv[2]);
  fs.mkdirSync(target, { recursive: true });
  const save = (name, data) => fs.writeFileSync(path.join(target, name), data);
  // Lettering is outlined to keep the signature independent of fonts.
  const signature = (fill) => mark.replace('width="512" height="512" viewBox="0 0 512 512"',
    'width="1420" height="400" viewBox="0 52 1420 400"').replace('</svg>',
    '<g transform="translate(53 0) skewX(-9)" fill="' + fill + '" fill-rule="evenodd">' +
    '<path d="M730 162L691 201C676 186 657 179 635 179C591 179 559 210 559 255S591 331 635 331C658 331 679 322 695 306L733 344C707 372 675 386 633 386C558 386 500 331 500 255S558 124 635 124C673 124 706 137 730 162Z"/>' +
    '<path d="M900 124C980 124 1037 180 1037 255S980 386 900 386S763 330 763 255S820 124 900 124ZM900 179C855 179 823 210 823 255S855 331 900 331S977 300 977 255S945 179 900 179Z"/>' +
    '<path d="M1092 381V129H1143L1278 283V129H1337V381H1287L1151 226V381Z"/></g></svg>');
  save('JL-CON-icone.svg', source + '\n');
  save('JL-CON-icone.ico', windows);
  save('JL-CON-monograma.svg', mark + '\n');
  for (const size of [32, 64, 128, 256, 512, 1024, 2048]) save('JL-CON-icone-' + size + '.png', png(source, size));
  save('JL-CON-monograma-2048.png', png(mark, 2048));
  for (const [bg, color] of [['claro', '#082555'], ['escuro', '#ecf8ff']]) {
    const wordmark = signature(color);
    const name = 'JL-CON-fundo-' + bg;
    save(name + '.svg', wordmark + '\n');
    save(name + '.png', png(wordmark, 2840));
  }
}
console.log('Marca JL CON gerada com o SVG original em azul.');
