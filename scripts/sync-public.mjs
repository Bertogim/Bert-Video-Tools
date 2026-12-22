// Copia frontend/ -> public/ sin ningun build: los .ts pasan a .js y se
// reescriben las referencias .ts -> .js en HTML/JS. Excluye node_modules.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(root, 'frontend');
const DEST = path.join(root, 'public');

const SKIP = new Set(['node_modules', '.git', 'viteDist']);

fs.rmSync(DEST, { recursive: true, force: true });

function copyDir(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const s = path.join(srcDir, entry.name);
    if (entry.isDirectory()) {
      copyDir(s, path.join(destDir, entry.name));
    } else {
      let name = entry.name;
      if (name.endsWith('.ts')) name = name.slice(0, -3) + '.js';
      const d = path.join(destDir, name);
      if (/\.(html|js|css)$/.test(name)) {
        let content = fs.readFileSync(s, 'utf-8');
        content = content.replace(/\.ts(?=['"\s)])/g, '.js');
        if (name.endsWith('.js')) {
          // Sin build no se pueden importar CSS desde JS: el navegador los
          // trata como módulo y falla por el MIME. Se enlazan con <link> en el HTML.
          content = content.replace(/^\s*import\s+['"][^'"]+\.css['"];?\s*$/gm, '');
        }
        fs.writeFileSync(d, content);
      } else {
        fs.copyFileSync(s, d);
      }
    }
  }
}

copyDir(SRC, DEST);

// assets/ vive en la raiz del proyecto (icono para HTML, bandeja y .desktop)
const ASSETS_SRC = path.join(root, 'assets');
const ASSETS_DEST = path.join(DEST, 'assets');
if (fs.existsSync(ASSETS_SRC)) {
  fs.mkdirSync(ASSETS_DEST, { recursive: true });
  for (const f of fs.readdirSync(ASSETS_SRC)) fs.copyFileSync(path.join(ASSETS_SRC, f), path.join(ASSETS_DEST, f));
}

console.log('public/ sincronizado desde frontend/ (sin build)');
