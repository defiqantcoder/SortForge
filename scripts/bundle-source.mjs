import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUTPUT_FILE = path.join(ROOT, 'sortforge_code.txt');

const EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  'target',
  'dist',
  'build',
  'coverage',
]);

const EXCLUDED_REL_DIRS = new Set([
  'src-tauri/icons',
  'src-tauri/gen',
]);

const EXCLUDED_FILES = new Set([
  'sortforge_code.txt',
  'package-lock.json',
  'cargo.lock',
  'yarn.lock',
  'pnpm-lock.yaml',
  '.ds_store',
]);

const BINARY_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.icns',
  '.bmp',
  '.pdf',
  '.zip',
  '.7z',
  '.gz',
  '.tar',
  '.exe',
  '.msi',
  '.dll',
  '.pdb',
  '.wasm',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
]);

function shouldExcludeFile(name) {
  const lower = name.toLowerCase();
  if (EXCLUDED_FILES.has(lower)) return true;
  if (lower.startsWith('.env')) return true;
  if (lower.endsWith('.lock')) return true;
  if (BINARY_EXTS.has(path.extname(lower))) return true;
  return false;
}

function collectFiles(dir, relBase = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  const results = [];
  for (const entry of entries) {
    const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name) || EXCLUDED_REL_DIRS.has(relPath)) {
        continue;
      }
      results.push(...collectFiles(fullPath, relPath));
    } else if (entry.isFile()) {
      if (shouldExcludeFile(entry.name)) continue;
      results.push({ relPath, fullPath });
    }
  }
  return results;
}

const files = collectFiles(ROOT);
const chunks = [
  `# SortForge Source Bundle`,
  `# Files: ${files.length}`,
  '',
];

let includedCount = 0;
for (const { relPath, fullPath } of files) {
  const buf = fs.readFileSync(fullPath);
  // Skip any unexpected binary file containing NUL bytes.
  if (buf.includes(0)) continue;

  const text = buf.toString('utf8').replace(/\r\n/g, '\n');
  chunks.push(`================================================================================`);
  chunks.push(`FILE: ${relPath}`);
  chunks.push(`================================================================================`);
  chunks.push(text.endsWith('\n') ? text : `${text}\n`);
  includedCount += 1;
}

const output = chunks.join('\n');
fs.writeFileSync(OUTPUT_FILE, output, 'utf8');
const kb = (Buffer.byteLength(output, 'utf8') / 1024).toFixed(1);
console.log(`Bundled ${includedCount} source files into sortforge_code.txt (${kb} KB).`);
