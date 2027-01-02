import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);

function walkJsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      results.push(full);
    }
  }
  return results;
}

describe('PWA shell & static safety checks', () => {
  it('manifest.webmanifest is valid JSON with existing relative PNG icons and Add expense shortcut', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8'));
    assert.equal(manifest.start_url, './');
    assert.ok(manifest.icons.length >= 3);
    for (const ic of manifest.icons) {
      assert.ok(ic.src.startsWith('./'), `Icon path should be relative: ${ic.src}`);
      assert.equal(fs.existsSync(path.join(ROOT, ic.src)), true, `Missing icon: ${ic.src}`);
    }
    assert.equal(manifest.shortcuts[0].name, 'Add expense');
    assert.ok(manifest.shortcuts[0].url.startsWith('./'));
  });

  it('every precache asset listed in sw.js exists on disk', () => {
    const swText = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    const match = /PRECACHE_ASSETS\s*=\s*\[([\s\S]*?)\];/.exec(swText);
    assert.ok(match, 'PRECACHE_ASSETS array not found in sw.js');
    const entries = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.ok(entries.length >= 15);
    for (const rel of entries) {
      if (rel === './') continue;
      assert.equal(fs.existsSync(path.join(ROOT, rel)), true, `Missing precache asset: ${rel}`);
    }
  });

  it('enforces no innerHTML, no alert/confirm/prompt, and no new Date("YYYY-MM-DD") across js/', () => {
    const files = walkJsFiles(path.join(ROOT, 'js'));
    assert.ok(files.length >= 10);
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      const rel = path.relative(ROOT, file);
      assert.equal(/\.\s*innerHTML\b/.test(src), false, `Found innerHTML in ${rel}`);
      assert.equal(/(?:^|[^\w.$])(?:window\.)?(?:alert|confirm|prompt)\s*\(/m.test(src), false, `Found blocking dialog in ${rel}`);
      assert.equal(/new\s+Date\s*\(\s*['"]\d{4}-\d{2}-\d{2}['"]\s*\)/.test(src), false, `Found new Date('YYYY-MM-DD') in ${rel}`);
    }
  });
});
