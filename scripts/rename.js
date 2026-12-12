#!/usr/bin/env node
// Renames the project everywhere: node scripts/rename.js "New Name" new-name
// Replaces "Homelab Portal" and "homelab-portal" in source, docs and config files.
import fs from 'node:fs';
import path from 'node:path';

const [display, slug] = process.argv.slice(2);
if (!display || !slug || !/^[a-z0-9-]+$/.test(slug)) {
  console.error('Usage: node scripts/rename.js "New Name" new-name   (the second one: lowercase letters, numbers and dashes)');
  process.exit(1);
}
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const skip = new Set(['node_modules', 'data', '.git', 'build', '.gradle']);
const exts = new Set(['.js', '.json', '.md', '.html', '.css', '.yml', '.example', '.xml', '.java', '.gradle', '.swift', '.xcconfig', '.plist', '.pbxproj', '']);
let changed = 0;
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!exts.has(path.extname(e.name)) && !['Dockerfile', '.env.example'].includes(e.name)) continue;
    if (e.name === 'package-lock.json' || e.name === 'rename.js') continue;
    const s = fs.readFileSync(p, 'utf8');
    const t = s.replaceAll('Homelab Portal', display).replaceAll('homelab-portal', slug);
    if (t !== s) { fs.writeFileSync(p, t); changed++; console.log('updated', path.relative(root, p)); }
  }
})(root);
console.log(`${changed} files updated. Run "npm install" to refresh package-lock.json.`);
