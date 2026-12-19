/** server/src/http.js — küçük yanıt yardımcıları. */

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

export const fail = (status, reason, extra = {}) => json({ ok: false, reason, ...extra }, status);

export async function readJson(request, limit = 8192) {
  const text = await request.text();
  if (text.length > limit) throw new Error('BODY_TOO_LARGE');
  return text ? JSON.parse(text) : {};
}
