/**
 * core/tournament/clock.js
 *
 * Fischer saati. Zaman her çağrıda dışarıdan (`now`, ms) verilir: sunucu kendi
 * saatini geçirir, testler sabit değerler geçirir. Saat yalnız geçerli bir
 * hamle ya da pas işlendiğinde güncellenir; ara istek, yenileme veya tekrar
 * gönderim süreyi değiştirmez.
 */

export function createClock({ initialMs, incrementMs }) {
  return { remaining: { 1: initialMs, 2: initialMs }, incrementMs, running: 0, since: null, paused: false };
}

/** Renk için `now` anındaki kalan süre (ms, en az 0). */
export function remainingAt(clock, color, now) {
  let r = clock.remaining[color];
  if (clock.running === color && !clock.paused && clock.since !== null) r -= now - clock.since;
  return Math.max(0, r);
}

export function startClock(clock, color, now) {
  clock.running = color;
  clock.since = now;
  clock.paused = false;
}

/** Saati işleyen oyuncunun süresi bitti mi? */
export function isFlagged(clock, now) {
  return Boolean(clock.running) && !clock.paused && remainingAt(clock, clock.running, now) <= 0;
}

/** Sıradaki süre dolumu anı; sunucu alarmı buna kurar. Saat durmuşsa null. */
export function deadline(clock) {
  if (!clock.running || clock.paused || clock.since === null) return null;
  return clock.since + clock.remaining[clock.running];
}

/**
 * Oynayanın geçerli hamlesini/pasını saate işler: geçen süreyi düşer, süre
 * bitmişse reddeder, bitmemişse bir kez artım ekler ve saati rakibe verir.
 */
export function chargeTurn(clock, color, now) {
  if (clock.running !== color) return { ok: false, reason: 'NOT_RUNNING' };
  if (clock.paused) return { ok: false, reason: 'PAUSED' };
  const left = clock.remaining[color] - (now - clock.since);
  if (left <= 0) {
    clock.remaining[color] = 0;
    return { ok: false, reason: 'TIMEOUT' };
  }
  clock.remaining[color] = left + clock.incrementMs;
  clock.running = 3 - color;
  clock.since = now;
  return { ok: true, remaining: clock.remaining[color] };
}

export function pauseClock(clock, now) {
  if (!clock.running || clock.paused) return false;
  clock.remaining[clock.running] = remainingAt(clock, clock.running, now);
  clock.paused = true;
  clock.since = null;
  return true;
}

export function resumeClock(clock, now) {
  if (!clock.paused) return false;
  clock.paused = false;
  clock.since = now;
  return true;
}

/** Saatleri durdurur (sayım, terk, sonuç). Kalan süre korunur. */
export function stopClock(clock, now) {
  if (clock.running && !clock.paused && clock.since !== null) {
    clock.remaining[clock.running] = remainingAt(clock, clock.running, now);
  }
  clock.running = 0;
  clock.since = null;
  clock.paused = false;
}

/** Hakemin gerekçeli süre düzeltmesi (kesinti sonrası). */
export function adjustClock(clock, color, deltaMs, now) {
  if (clock.running === color && !clock.paused) {
    clock.remaining[color] = remainingAt(clock, color, now);
    clock.since = now;
  }
  clock.remaining[color] = Math.max(0, clock.remaining[color] + deltaMs);
}
