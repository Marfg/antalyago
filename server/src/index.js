/**
 * server/src/index.js
 *
 * Worker: CORS, oturum doğrulama ve yönlendirme. Statik site antalyago.net'te
 * kalır; tarayıcı bu API'ye `Authorization: Bearer` ile komut gönderir.
 * Çerez kullanılmaz (farklı alan adı, CSRF yok). WebSocket'te belirteç
 * `Sec-WebSocket-Protocol` ile gelir, adreste görünmez.
 *
 *   /api/match/:id/...     oyuncu ve öğretmen (oturum gerekli) → MatchObject
 *   /api/watch/:publicId   girişsiz izleyici → MatchObject (yalnız publicView)
 *   /api/...               geri kalan her şey → TournamentObject
 */
import { TournamentObject } from './tournamentObject.js?v=2026-12-21.11';
import { MatchObject } from './matchObject.js?v=2026-12-21.11';
import { fail } from './http.js?v=2026-12-21.11';

export { TournamentObject, MatchObject };

const MATCH_RE = /^\/api\/match\/([A-Za-z0-9_-]{1,64})\/(view|command|chat|chat\/mute|chat\/report|chat\/disable|ws)$/;
const WATCH_RE = /^\/api\/watch\/([0-9a-f]{18})(?:\/(ws))?$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const cors = origin && allowed.includes(origin)
      ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '600', Vary: 'Origin' }
      : {};
    if (request.method === 'OPTIONS') return new Response(null, { status: origin && cors['Access-Control-Allow-Origin'] ? 204 : 403, headers: cors });
    if (origin && !cors['Access-Control-Allow-Origin']) return fail(403, 'ORIGIN_NOT_ALLOWED');
    if (!url.pathname.startsWith('/api/')) return fail(404, 'NOT_FOUND');

    const response = await route(request, env, url);
    if (response.status === 101) return response;
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(response.body, { status: response.status, headers });
  },
};

async function route(request, env, url) {
  const tournament = env.TOURNAMENT.get(env.TOURNAMENT.idFromName(env.TOURNAMENT_ID || 'pilot'));
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const isWs = request.headers.get('Upgrade') === 'websocket';

  const match = url.pathname.match(MATCH_RE);
  if (match) {
    const [, matchId, action] = match;
    const token = isWs ? wsToken(request) : bearer(request);
    const actor = await auth(tournament, token);
    if (!actor) return fail(401, 'AUTH_REQUIRED');
    if (action === 'ws' && !isWs) return fail(426, 'UPGRADE_REQUIRED');
    return forwardToMatch(env, matchId, action === 'ws' ? '/ws' : `/${action}`, request, actor);
  }

  const watch = url.pathname.match(WATCH_RE);
  if (watch) {
    const [, publicId, ws] = watch;
    const res = await tournament.fetch(`https://do/internal/public/${publicId}`);
    if (!res.ok) return fail(404, 'NOT_FOUND');
    const { matchId } = await res.json();
    if (ws && !isWs) return fail(426, 'UPGRADE_REQUIRED');
    return forwardToMatch(env, matchId, ws ? '/ws' : '/view', request, { role: 'spectator' }, { spectator: true });
  }

  if (url.pathname.startsWith('/api/internal') || url.pathname.startsWith('/internal')) return fail(404, 'NOT_FOUND');
  const headers = new Headers(request.headers);
  headers.set('x-client-ip', ip);
  // Sorgu yalnız öğretmenin oyun kaydı listesinde kullanılır (?match= / ?round=).
  return tournament.fetch(new Request(`https://do${url.pathname}${url.pathname === '/api/teacher/games' ? url.search : ''}`, { method: request.method, headers, body: request.method === 'GET' ? null : request.body }));
}

async function auth(tournament, token) {
  if (!token) return null;
  const res = await tournament.fetch('https://do/internal/auth', { headers: { 'x-token': token } });
  return (await res.json()).actor;
}

function forwardToMatch(env, matchId, path, request, actor, { spectator = false } = {}) {
  const stub = env.MATCH.get(env.MATCH.idFromName(matchId));
  const headers = new Headers();
  headers.set('x-actor', JSON.stringify(spectator ? { role: 'spectator' } : actor));
  if (request.headers.get('Upgrade')) headers.set('Upgrade', request.headers.get('Upgrade'));
  if (wsToken(request)) headers.set('x-ws-protocol', 'agt.v1');
  if (spectator && request.method !== 'GET') return fail(405, 'READ_ONLY');
  return stub.fetch(new Request(`https://do${path}`, { method: request.method, headers, body: request.method === 'GET' ? null : request.body }));
}

function bearer(request) {
  const h = request.headers.get('Authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

/** new WebSocket(url, ['agt.v1', token]) */
function wsToken(request) {
  const parts = (request.headers.get('Sec-WebSocket-Protocol') || '').split(',').map(s => s.trim());
  return parts[0] === 'agt.v1' && parts[1] ? parts[1] : null;
}
