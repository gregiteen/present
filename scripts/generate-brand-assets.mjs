/**
 * Generate Present's complete vector + high-DPI raster brand asset pack
 * (`favicon.{svg,png,ico}`, `apple-touch-icon.png`, `icon-{192,512}.png`,
 * `brand/present-pwa-{192,512}.png`, `brand/present-og-1200x630.png`,
 * and `extension/icons/icon-{16,32,48,128}.png`) and remove dead legacy
 * `brand/total-recall-*` files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'frontend', 'public');
const BRAND_DIR = path.join(PUBLIC_DIR, 'brand');
const EXT_ICONS_DIR = path.join(ROOT, 'extension', 'icons');

function markHtml(size) {
  const rx = Math.round(size * (14 / 64) * 10) / 10;
  const stroke = Math.max(1, Math.round(size * (1.5 / 64) * 10) / 10);
  const inset = stroke / 2;
  const box = size - stroke;
  const fontSize = Math.round(size * (37 / 64) * 10) / 10;
  const textX = Math.round(size * (15.5 / 64) * 10) / 10;
  const textY = Math.round(size * (45 / 64) * 10) / 10;
  const barX = Math.round(size * (40.5 / 64) * 10) / 10;
  const barY = Math.round(size * (17 / 64) * 10) / 10;
  const barW = Math.max(1.2, Math.round(size * (3.2 / 64) * 10) / 10);
  const barH = Math.round(size * (29 / 64) * 10) / 10;
  const barRx = Math.round(size * (0.6 / 64) * 10) / 10;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:${size}px;height:${size}px;background:transparent;overflow:hidden}
  </style></head><body>
  <svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none">
    <rect x="${inset}" y="${inset}" width="${box}" height="${box}" rx="${rx}" fill="#09090b" stroke="#475569" stroke-width="${stroke}"/>
    <text x="${textX}" y="${textY}" fill="#f4f4f5" font-family="Inter, -apple-system, BlinkMacSystemFont, 'SF Pro Display', sans-serif" font-size="${fontSize}" font-weight="500" letter-spacing="-0.03em">p</text>
    <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="${barRx}" fill="#f4f4f5"/>
  </svg></body></html>`;
}

function ogCardHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}
    html,body{
      margin:0;padding:0;width:1200px;height:630px;overflow:hidden;
      background:#09090b;color:#f4f4f5;
      font-family:Inter, -apple-system, BlinkMacSystemFont, 'SF Pro Display', sans-serif;
      -webkit-font-smoothing:antialiased;
    }
    .canvas{
      width:1200px;height:630px;padding:68px 80px;
      display:flex;flex-direction:column;justify-content:space-between;
      position:relative;
      background:
        radial-gradient(circle at 88% 16%, rgba(255,255,255,0.055), transparent 44%),
        linear-gradient(180deg, #09090b 0%, #0c0c0f 100%);
      border:1px solid #27272a;
    }
    .top{display:flex;align-items:center;justify-content:space-between}
    .wordmark{display:flex;align-items:center;gap:6px;font-size:44px;font-weight:500;letter-spacing:-0.035em;color:#ffffff}
    .cursor{display:inline-block;width:3.2px;height:38px;background:#f4f4f5;border-radius:1px;margin-left:2px}
    .pill{
      padding:8px 16px;border-radius:999px;border:1px solid #27272a;
      background:rgba(255,255,255,0.03);color:#a1a1aa;
      font-family:'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size:15px;letter-spacing:-0.01em;
    }
    .mid{max-width:980px}
    h1{margin:0 0 18px;font-size:58px;font-weight:500;letter-spacing:-0.035em;line-height:1.08;color:#ffffff}
    p{margin:0;font-size:24px;line-height:1.48;color:#a1a1aa;max-width:860px}
    .bottom{display:flex;align-items:center;justify-content:space-between;gap:24px}
    .term{
      display:inline-flex;align-items:center;gap:14px;
      padding:14px 22px;border-radius:12px;border:1px solid #27272a;background:#111114;
      font-family:'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;font-size:19px;color:#f4f4f5;
    }
    .prompt{color:#71717a}
    .domain{
      font-family:'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size:19px;color:#d4d4d8;
    }
  </style></head><body>
    <div class="canvas">
      <div class="top">
        <div class="wordmark"><span>present</span><span class="cursor"></span></div>
        <div class="pill">MIT Open-Core · SSSS v2 · 19 Core Plugins</div>
      </div>
      <div class="mid">
        <h1>Your AI tools are always in the present.</h1>
        <p>Current project decisions, portable SSSS Markdown memory, and compiled CLI capabilities across every coding harness and device.</p>
      </div>
      <div class="bottom">
        <div class="term"><span class="prompt">$</span><span>npm install -g present-cli &nbsp;·&nbsp; prsnt recall</span></div>
        <div class="domain">present.gregiteen.xyz</div>
      </div>
    </div>
  </body></html>`;
}

function buildSinglePngIco(pngBuffer, size = 32) {
  const header = Buffer.alloc(6 + 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(size >= 256 ? 0 : size, 6);
  header.writeUInt8(size >= 256 ? 0 : size, 7);
  header.writeUInt8(0, 8);
  header.writeUInt8(0, 9);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(pngBuffer.length, 14);
  header.writeUInt32LE(header.length, 18);
  return Buffer.concat([header, pngBuffer]);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const iconTargets = [
      { size: 16, out: [path.join(EXT_ICONS_DIR, 'icon-16.png')] },
      { size: 32, out: [path.join(EXT_ICONS_DIR, 'icon-32.png')] },
      { size: 48, out: [path.join(EXT_ICONS_DIR, 'icon-48.png')] },
      { size: 64, out: [path.join(PUBLIC_DIR, 'favicon.png')] },
      { size: 128, out: [path.join(EXT_ICONS_DIR, 'icon-128.png')] },
      { size: 180, out: [path.join(PUBLIC_DIR, 'apple-touch-icon.png')] },
      { size: 192, out: [path.join(PUBLIC_DIR, 'icon-192.png'), path.join(BRAND_DIR, 'present-pwa-192.png')] },
      { size: 512, out: [path.join(PUBLIC_DIR, 'icon-512.png'), path.join(BRAND_DIR, 'present-pwa-512.png')] },
    ];

    let png32 = null;
    for (const target of iconTargets) {
      const page = await browser.newPage({
        viewport: { width: target.size, height: target.size },
        deviceScaleFactor: 1,
      });
      await page.setContent(markHtml(target.size), { waitUntil: 'load' });
      const buf = await page.screenshot({ type: 'png', omitBackground: true });
      await page.close();
      if (target.size === 32) png32 = buf;
      for (const dest of target.out) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, buf);
      }
    }

    if (png32) {
      fs.writeFileSync(path.join(PUBLIC_DIR, 'favicon.ico'), buildSinglePngIco(png32, 32));
    }

    const ogPage = await browser.newPage({
      viewport: { width: 1200, height: 630 },
      deviceScaleFactor: 1,
    });
    await ogPage.setContent(ogCardHtml(), { waitUntil: 'load' });
    const ogBuf = await ogPage.screenshot({ type: 'png' });
    await ogPage.close();
    fs.writeFileSync(path.join(BRAND_DIR, 'present-og-1200x630.png'), ogBuf);

    const deadAssets = [
      'total-recall-badge.jpg',
      'total-recall-icon.svg',
      'total-recall-lockup-dark.svg',
      'total-recall-lockup-transparent.png',
      'total-recall-lockup.png',
      'total-recall-mark.svg',
    ];
    const removed = [];
    for (const rel of deadAssets) {
      const full = path.join(BRAND_DIR, rel);
      if (fs.existsSync(full)) {
        fs.unlinkSync(full);
        removed.push(rel);
      }
    }

    console.log(JSON.stringify({
      ok: true,
      generated: [
        ...iconTargets.flatMap(t => t.out.map(p => path.relative(ROOT, p))),
        'frontend/public/favicon.ico',
        'frontend/public/brand/present-og-1200x630.png',
      ],
      removed,
    }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
