/**
 * adapters/tournament/client.js
 *
 * Turnuva sunucusuyla konuşan tek katman: oturum, komutlar, canlı bağlantı,
 * yeniden bağlanma ve abonelik temizliği. Görünümler sunucuyu doğrudan
 * çağırmaz. Belirteç yalnız bu cihazda (localStorage) durur; "Çıkış yap"
 * hem sunucudaki oturumu hem yerel kaydı siler (ortak cihaz).
 */

const TOKEN_KEY = 'antalyago-turnuva-oturum';

/**
 * API adresi: yerelde ?api= > <html data-turnuva-api> > 127.0.0.1:8787.
 * Yayındaki sitede yalnız data-turnuva-api geçerlidir: ?api= orada yok
 * sayılır, yoksa biri öğrencilere başka sunucuya giden bir bağlantı
 * gönderip şifreleri toplayabilirdi.
 */
export function apiBase() {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  const q = local ? new URLSearchParams(location.search).get('api') : null;
  if (q && /^https?:\/\/[^/]+$/.test(q)) return q;
  const attr = document.documentElement.dataset.turnuvaApi;
  if (attr) return attr;
  if (local) return 'http://127.0.0.1:8787';
  return null;
}

function store() { try { return window.localStorage; } catch { return null; } }

/**
 * Öğrencinin kendi adı: sunucu adı yalnız öğretmen anahtarıyla şifreli tutar,
 * bu yüzden kartta gösterilecek ad yalnız kayıt olunan cihazda durur.
 * Çıkışta ve başka bir girişte silinir (ortak cihaz).
 */
const NAME_KEY = 'antalyago-turnuva-adim';
export const myName = {
  read: () => store()?.getItem(NAME_KEY) || null,
  set: name => store()?.setItem(NAME_KEY, name),
  clear: () => store()?.removeItem(NAME_KEY),
};

export const session = {
  get token() { return store()?.getItem(TOKEN_KEY) || null; },
  set(token, role) { store()?.setItem(TOKEN_KEY, JSON.stringify({ token, role })); },
  read() { try { return JSON.parse(store()?.getItem(TOKEN_KEY) || 'null'); } catch { return null; } },
  clear() { store()?.removeItem(TOKEN_KEY); },
};

export class ApiError extends Error {
  constructor(status, data) {
    super(data?.message || data?.reason || `HTTP ${status}`);
    this.status = status;
    this.data = data;
  }
}

export function createClient(base = apiBase()) {
  const auth = () => session.read()?.token;

  async function request(method, path, body) {
    if (!base) throw new ApiError(0, { message: 'Turnuva sunucusu bu sitede henüz açık değil.' });
    const headers = { 'content-type': 'application/json' };
    const token = auth();
    if (token) headers.Authorization = `Bearer ${token}`;
    let res;
    try {
      res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    } catch {
      throw new ApiError(0, { message: 'Sunucuya ulaşılamadı. Bağlantını kontrol et.' });
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && token) session.clear();
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  }

  const get = path => request('GET', path);
  const post = (path, body = {}) => request('POST', path, body);
  const rid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));

  return {
    base,
    info: () => get('/api/info'),
    live: () => get('/api/live'),
    watch: publicId => get(`/api/watch/${encodeURIComponent(publicId)}`),
    async register(data, plainName) { const r = await post('/api/register', data); session.set(r.token, 'player'); myName.set(plainName); return r; },
    async login(schoolNo, pin) { const r = await post('/api/login', { schoolNo, pin }); session.set(r.token, 'player'); myName.clear(); return r; },
    async resetPin(data) { const r = await post('/api/reset-pin', data); session.set(r.token, 'player'); myName.clear(); return r; },
    async teacherLogin(password, code) { const r = await post('/api/teacher/login', { password, code }); session.set(r.token, 'teacher'); return r; },
    async logout() { try { await post('/api/logout'); } catch { /* yine de yerelde sil */ } session.clear(); myName.clear(); },
    me: () => get('/api/me'),
    saveAvailability: (round, slots, noneFit) => post('/api/availability', { round, slots, noneFit, ranked: true }),
    changeAvatar: animal => post('/api/avatar', { animal }),
    messages: () => get('/api/messages'),
    sendMessage: (kind, note, matchId) => post('/api/messages', { kind, note, matchId }),
    readMessages: () => post('/api/messages/read', {}),
    requestReschedule: (matchId, note) => post('/api/reschedule', { matchId, note }),
    confirmTime: matchId => post('/api/confirm-time', { matchId }),
    proposeTime: (matchId, day, time) => post('/api/time-proposal', { matchId, day, time }),
    respondTime: (matchId, accept) => post('/api/time-response', { matchId, accept }),
    gameSgf: matchId => post('/api/sgf', { matchId }),

    matchView: id => get(`/api/match/${id}/view`),
    command: (id, type, args = {}) => post(`/api/match/${id}/command`, { type, requestId: rid(), ...args }),
    chat: (id, phraseId) => post(`/api/match/${id}/chat`, { messageId: rid(), phraseId }),
    teacherChat: (id, text) => post(`/api/match/${id}/chat`, { text }),
    mute: (id, on) => post(`/api/match/${id}/chat/mute`, { on }),
    report: (id, seq, reason) => post(`/api/match/${id}/chat/report`, { seq, reason }),
    disableChat: id => post(`/api/match/${id}/chat/disable`),

    teacher: {
      key: () => get('/api/teacher/key'),
      setKey: (publicKey, wrapped) => post('/api/teacher/key', { publicKey, wrapped }),
      entries: () => get('/api/teacher/entries'),
      allowlist: () => get('/api/teacher/allowlist'),
      messages: () => get('/api/teacher/messages'),
      reply: (playerId, text) => post('/api/teacher/messages-reply', { playerId, text }),
      readThread: playerId => post('/api/teacher/messages-read', { playerId }),
      matchTime: (matchId, day, time) => post('/api/teacher/match-time', { matchId, day, time }),
      correctResult: (matchId, winner, reason, note) => post('/api/teacher/result-correct', { matchId, winner, reason, note }),
      saveAllowlist: (entries, mode) => post('/api/teacher/allowlist', { entries, mode }),
      addNameChecks: entries => post('/api/teacher/allowlist-checks', { entries }),
      shownNames: entries => post('/api/teacher/shown-names', { entries }),
      setRegistration: open => post('/api/teacher/registration', { open }),
      setLateRegistration: open => post('/api/teacher/late-registration', { open }),
      verify: (entryId, verified, active) => post('/api/teacher/verify', { entryId, verified, active }),
      resetPin: entryId => post('/api/teacher/reset-pin', { entryId }),
      slots: (round, startsAt) => post('/api/teacher/slots', { round, startsAt }),
      draft: seed => post('/api/teacher/draft', seed ? { seed } : {}),
      swapColors: (round, table, note) => post('/api/teacher/swap-colors', { round, table, note }),
      publish: (round, draftVersion) => post('/api/teacher/publish', { round, draftVersion }),
      live: () => get('/api/teacher/live'),
      close: (round, acceptUnfinished, note) => post('/api/teacher/close', { round, acceptUnfinished, note }),
      standings: () => get('/api/teacher/standings'),
      reports: () => get('/api/teacher/reports'),
      alerts: () => get('/api/teacher/alerts'),
      pushKey: () => get('/api/teacher/push-key'),
      pushSubscribe: (subscription, label) => post('/api/teacher/push-subscribe', { subscription, label }),
      pushUnsubscribe: endpoint => post('/api/teacher/push-unsubscribe', { endpoint }),
      pushTest: () => post('/api/teacher/push-test', {}),
      reschedules: () => get('/api/teacher/reschedules'),
      games: (q = {}) => get(`/api/teacher/games${q.match ? `?match=${encodeURIComponent(q.match)}` : q.round ? `?round=${q.round}` : ''}`),
      async csv() {
        const res = await fetch(`${base}/api/teacher/standings.csv`, { headers: { Authorization: `Bearer ${auth()}` } });
        if (!res.ok) throw new ApiError(res.status, {});
        return res.text();
      },
    },

    /**
     * Canlı abonelik. Kopunca artan beklemeyle yeniden bağlanır; dönen
     * fonksiyon aboneliği ve zamanlayıcıları temizler.
     */
    subscribe(path, onState, onStatus = () => {}) {
      let ws = null, closed = false, retry = 0, timer = null, ping = null;
      const url = base.replace(/^http/, 'ws') + path;
      const open = () => {
        const token = auth();
        ws = token && path.startsWith('/api/match/') ? new WebSocket(url, ['agt.v1', token]) : new WebSocket(url);
        ws.addEventListener('open', () => { retry = 0; onStatus('open'); ping = setInterval(() => ws.readyState === 1 && ws.send('ping'), 25000); });
        ws.addEventListener('message', e => { if (e.data === 'pong') return; const m = JSON.parse(e.data); if (m.type === 'state') onState(m.view); });
        ws.addEventListener('close', () => {
          clearInterval(ping);
          if (closed) return;
          onStatus('reconnecting');
          timer = setTimeout(open, Math.min(15000, 500 * 2 ** retry++));
        });
      };
      open();
      return () => { closed = true; clearTimeout(timer); clearInterval(ping); try { ws?.close(); } catch { /* */ } };
    },
  };
}
