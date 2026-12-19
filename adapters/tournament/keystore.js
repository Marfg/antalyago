/**
 * adapters/tournament/keystore.js
 *
 * Öğretmenin çözülmüş ad anahtarını bu tarayıcıda tutar (IndexedDB). Anahtar
 * dışa aktarılamaz bir CryptoKey'dir: sayfa onu kullanabilir ama baytlarını
 * okuyamaz. Öğretmen çıkış yapınca silinir. Hiçbir yere gönderilmez.
 */
const DB = 'antalyago-turnuva';
const STORE = 'anahtar';
const ID = 'ogretmen';

function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function run(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
}

/** { key: CryptoKey, x: açık anahtarın x'i } — sunucudaki anahtarla eşleşmeyi denetlemek için. */
export async function loadTeacherKey() {
  try { return (await run('readonly', s => s.get(ID))) || null; } catch { return null; }
}
export async function saveTeacherKey(key, publicJwk) {
  try { await run('readwrite', s => s.put({ key, x: publicJwk.x }, ID)); return true; } catch { return false; }
}
export async function clearTeacherKey() {
  try { await run('readwrite', s => s.delete(ID)); } catch { /* yok */ }
}
