// Git deploy build step: binary assets (eagle.jpg, arena.webp, mp3) GitHub
// repo root me pehle se hain, wahan se cloudflare/public me copy karo.
// welcome-voice.mp3 repo root me nahi hai, isliye wo base64 text
// (scripts/welcome-voice.mp3.b64) se decode hota hai.
// Chalao: node scripts/copy-assets.mjs   (cloudflare/ folder se, ya
// cloudflare/pages se --pages flag ke saath — dono jagah se sahi chale isliye
// repo root script ki location se dhoondha jata hai.)
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cloudflareDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(cloudflareDir, '..');
const publicDir = join(cloudflareDir, 'public');
mkdirSync(publicDir, { recursive: true });

for (const name of ['eagle.jpg', 'arena.webp', 'bermuda.mp3', 'welcome.mp3']) {
  const src = join(repoRoot, name);
  if (existsSync(src)) {
    copyFileSync(src, join(publicDir, name));
    console.log('copied', name);
  } else if (existsSync(join(publicDir, name))) {
    console.log('already present, skip', name);
  } else {
    throw new Error('asset nahi mila: ' + name + ' (repo root me hona chahiye)');
  }
}

const b64 = readFileSync(join(cloudflareDir, 'scripts', 'welcome-voice.mp3.b64'), 'utf8');
writeFileSync(join(publicDir, 'welcome-voice.mp3'), Buffer.from(b64.replace(/\s+/g, ''), 'base64'));
console.log('decoded welcome-voice.mp3');

// PWA icons (binary GitHub push nahi hote, base64 text se decode)
for (const name of ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'otp-countdown.gif', 'arena-1024.webp', 'eagle-640.jpg']) {
  const p = join(cloudflareDir, 'scripts', name + '.b64');
  if (existsSync(p)) {
    writeFileSync(join(publicDir, name),
      Buffer.from(readFileSync(p, 'utf8').replace(/\s+/g, ''), 'base64'));
    console.log('decoded', name);
  }
}

// Latest APK (binary push nahi hota, base64 tukdo se jod kar decode)
// Tukdo ki ginti PGA-ESPORTS.apk.parts.txt me hai — purane bache hue
// tukde jud kar APK kharab na karein (2026-12-17 ko yahi glitch hua tha).
{
  let b64 = '';
  const countFile = join(cloudflareDir, 'scripts', 'PGA-ESPORTS.apk.parts.txt');
  const maxParts = existsSync(countFile)
    ? parseInt(readFileSync(countFile, 'utf8').trim(), 10) || 0 : 999;
  for (let i = 0; i < maxParts; i++) {
    const p = join(cloudflareDir, 'scripts',
      'PGA-ESPORTS.apk.b64.part' + String(i).padStart(2, '0'));
    if (!existsSync(p)) break;
    b64 += readFileSync(p, 'utf8').trim();
  }
  if (b64) {
    writeFileSync(join(publicDir, 'PGA-ESPORTS.apk'), Buffer.from(b64, 'base64'));
    console.log('decoded PGA-ESPORTS.apk');
  }
}

// sql.js WASM (binary push nahi hota, base64 tukdo se decode karke
// src/sql-wasm.wasm banta hai — Worker use module ki tarah import karta hai,
// Workers me bytes se WASM compile band hai isliye file zaroori hai)
{
  let b64 = '';
  for (let i = 0; ; i++) {
    const p = join(cloudflareDir, 'scripts',
      'sql-wasm.wasm.b64.part' + String(i).padStart(2, '0'));
    if (!existsSync(p)) break;
    b64 += readFileSync(p, 'utf8').trim();
  }
  if (!b64) throw new Error('sql-wasm.wasm.b64 parts nahi mile');
  writeFileSync(join(cloudflareDir, 'src', 'sql-wasm.wasm'),
    Buffer.from(b64, 'base64'));
  console.log('decoded src/sql-wasm.wasm');
}
