/**
 * scripts/stamp-tournament.mjs
 *
 * Turnuva sayfasının (turnuva.html) tarayıcıya giden bütün yerel
 * dosyalarına ?v=<sürüm> damgası basar. antalyago.net Cloudflare
 * üzerinden yayınlanır ve .js/.css dosyalarını saatlerce önbellekte
 * tutar; damga olmadan telefonlar eski kodla kalır (2026-12-20: öğretmen
 * girişi düzeltmesi telefona saatlerce ulaşmadı). Her yeni sürüm daha önce
 * görülmemiş adresler kullanmalı ve yalnız giriş dosyasını değil bütün
 * dolaylı importları da damgalamalı; yoksa yarım sürüm yüklenir.
 *
 *   node scripts/stamp-tournament.mjs            (sürüm: şu anki zaman)
 *   node scripts/stamp-tournament.mjs 2027-01-10.1
 *   node scripts/stamp-tournament.mjs --check    (damgasız ya da karışık import varsa hata)
 *
 * Damga idempotenttir: var olan ?v=... değiştirilir. core/tournament ve
 * server/src de damgalanır; Wrangler (esbuild) ve Node sorgu ekini çözer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = path.join(ROOT, 'turnuva.html');
const ENTRY = path.join(ROOT, 'views/tournament/app.js');
const check = process.argv.includes('--check');
const arg = process.argv.slice(2).find(a => !a.startsWith('--'));
const version = arg || new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})/, '$1.');
if (!/^[\w.-]+$/.test(version)) { console.error('Sürüm yalnız harf, rakam, nokta ve tire içerebilir.'); process.exit(1); }

// from './x.js' · import './x.js' · import('./x.js') — yalnız göreli yollar.
const SPEC = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"?]+\.js)(\?v=[\w.-]+)?\2/g;

const seen = new Set();
const versions = new Set();
let unstamped = 0;
let changed = 0;

function visit(file) {
  if (seen.has(file)) return;
  seen.add(file);
  const src = fs.readFileSync(file, 'utf8');
  const deps = [];
  const out = src.replace(SPEC, (all, head, q, spec, tag) => {
    deps.push(path.resolve(path.dirname(file), spec));
    if (tag) versions.add(tag.slice(3)); else unstamped += 1;
    return `${head}${q}${spec}?v=${version}${q}`;
  });
  if (!check && out !== src) { fs.writeFileSync(file, out); changed += 1; }
  for (const d of deps) visit(d);
}

visit(ENTRY);
// Sunucu da aynı çekirdeği paketler: orada da aynı damga olsun ki bir modül
// pakette iki kez (damgalı ve damgasız) yer almasın.
for (const dir of ['core/tournament', 'server/src']) {
  for (const f of fs.readdirSync(path.join(ROOT, dir))) if (f.endsWith('.js')) visit(path.join(ROOT, dir, f));
}

// turnuva.html: giriş modülü ve turnuvaya özgü stil dosyası.
const html = fs.readFileSync(HTML, 'utf8');
const htmlOut = html
  .replace(/(import\(\s*)(['"])(\.\/views\/tournament\/app\.js)(\?v=[\w.-]+)?\2/, (all, head, q, spec, tag) => {
    if (tag) versions.add(tag.slice(3)); else unstamped += 1;
    return `${head}${q}${spec}?v=${version}${q}`;
  })
  .replace(/(href=)(["'])(styles\/tournament\.css)(\?v=[\w.-]+)?\2/, (all, head, q, spec, tag) => {
    if (tag) versions.add(tag.slice(3)); else unstamped += 1;
    return `${head}${q}${spec}?v=${version}${q}`;
  });
if (!check && htmlOut !== html) { fs.writeFileSync(HTML, htmlOut); changed += 1; }

const rel = [...seen].map(f => path.relative(ROOT, f).replace(/\\/g, '/'));
if (check) {
  if (unstamped || versions.size > 1) {
    console.error(`Turnuva damgası tutarsız: ${unstamped} damgasız import, sürümler: ${[...versions].join(', ') || '-'}`);
    console.error('Düzeltmek için: node scripts/stamp-tournament.mjs');
    process.exit(1);
  }
  console.log(`Turnuva damgası tutarlı (${[...versions][0]}), ${rel.length} modül.`);
} else {
  console.log(`Turnuva sürümü ${version}: ${changed} dosya güncellendi, ${rel.length} modül.`);
}
