/**
 * Renders android launcher icons (all densities) from logos/chapp-app-icon.svg.
 * Usage: node scripts/generate-icons.js   (requires `npm i -D sharp`)
 */
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');

const SVG = path.join(__dirname, '..', 'logos', 'chapp-app-icon.svg');
const RES = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'res');

const DENSITIES = {
  'mipmap-mdpi': 48,
  'mipmap-hdpi': 72,
  'mipmap-xhdpi': 96,
  'mipmap-xxhdpi': 144,
  'mipmap-xxxhdpi': 192,
};

async function main() {
  const svg = fs.readFileSync(SVG);
  for (const [dir, size] of Object.entries(DENSITIES)) {
    const outDir = path.join(RES, dir);
    fs.mkdirSync(outDir, { recursive: true });
    for (const name of ['ic_launcher.png', 'ic_launcher_round.png']) {
      await sharp(svg, { density: 300 })
        .resize(size, size)
        .png()
        .toFile(path.join(outDir, name));
      console.log(`${dir}/${name} (${size}px)`);
    }
  }
  console.log('Done.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
