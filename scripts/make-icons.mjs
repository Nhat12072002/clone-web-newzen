// Renders build/icon.svg to the PNG icons the desktop app uses, with Electron's own Chromium.
// Run after changing the SVG:  npm run icons
//   build/icon.png    1024 px, source for the installer and the .exe/.ico (electron-builder)
//   desktop/icon.png   256 px, window icon on Linux and the icon of notifications
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SIZE = 1024;
const OUTPUTS = [
  [path.join(ROOT, 'build', 'icon.png'), 1024],
  [path.join(ROOT, 'desktop', 'icon.png'), 256],
];

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  try {
    const svg = fs.readFileSync(path.join(ROOT, 'build', 'icon.svg'), 'utf8');
    const html = `<!doctype html><html><head><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;width:${SIZE}px;height:${SIZE}px}</style></head><body>${svg}</body></html>`;
    const win = new BrowserWindow({
      show: false,
      width: SIZE,
      height: SIZE,
      frame: false,
      transparent: true,
      webPreferences: { offscreen: true },
    });
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const image = await win.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE });
    const { width, height } = image.getSize();
    if (width !== SIZE || height !== SIZE) throw new Error(`rendered ${width}x${height}, expected ${SIZE}x${SIZE}`);
    // A corner pixel must stay transparent, or the icon would show a dark square around it.
    const corner = image.crop({ x: 0, y: 0, width: 1, height: 1 }).toBitmap();
    if (corner[3] !== 0) throw new Error('the background did not render transparent');
    for (const [file, size] of OUTPUTS) {
      const out = size === SIZE ? image : image.resize({ width: size, height: size, quality: 'best' });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, out.toPNG());
      console.log(`${path.relative(ROOT, file)}  ${size}x${size}`);
    }
    app.exit(0);
  } catch (err) {
    console.error(`make-icons: ${err.message}`);
    app.exit(1);
  }
});
