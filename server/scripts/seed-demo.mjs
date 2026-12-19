/**
 * Yerel tarayıcı denemesi için kurgusal veri: öğretmen saat açar, üç kurgusal
 * öğrenci kaydolur. Gerçek öğrenci verisi yoktur. Yalnız yerel sunucuya yazar.
 *   node scripts/seed-demo.mjs [api] [dakika]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { totpAt } from '../src/crypto.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const API = process.argv[2] || 'http://127.0.0.1:8787';
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(API)) throw new Error('Yalnız yerel sunucu');
const minutes = Number(process.argv[3] || 3);
const vars = Object.fromEntries(fs.readFileSync(path.join(here, '..', '.dev.vars'), 'utf8').split('\n').filter(l => l.includes('=')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const H = { 'content-type': 'application/json', Origin: 'http://localhost:3000' };
const post = async (p, body, token) => {
  const r = await fetch(API + p, { method: 'POST', headers: { ...H, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const d = await r.json(); if (!r.ok) throw new Error(`${p} ${r.status} ${JSON.stringify(d)}`); return d;
};
const code = await totpAt(vars.TEACHER_TOTP_SECRET, Math.floor(Date.now() / 30000));
const { token } = await post('/api/teacher/login', { password: vars.TEACHER_DEV_PASSWORD, code });
const minute = 60000, start = Math.ceil((Date.now() + minutes * minute) / minute) * minute;
await post('/api/teacher/slots', { round: 1, startsAt: [start, start + 75 * minute] }, token);
await post('/api/teacher/slots', { round: 2, startsAt: [start + 24 * 60 * minute, start + 25 * 60 * minute] }, token);
const info = await (await fetch(API + '/api/info', { headers: H })).json();
const s1 = info.slots[1][0].id, s2 = info.slots[2][0].id;
for (const [name, schoolNo, section, pin] of [['Ayşe Kaya', '0101', '5-A', '1111'], ['Mert Yılmaz', '0102', '6-B', '2222'], ['Zeynep Tunç', '0103', '7-A', '3333']]) {
  await post('/api/register', { name, schoolNo, section, pin, pinRepeat: pin, availability: { 1: { slots: [s1], noneFit: false }, 2: { slots: [s2], noneFit: false } } });
}
console.log('Hazır: 3 kurgusal kayıt; 1. tur ilk saat', new Date(start).toLocaleTimeString('tr-TR', { timeZone: 'Europe/Istanbul' }));
