/**
 * tahta/recorder.js — Sınıf Sahnesi ders kaydı.
 *
 * Tarayıcının ekran paylaşımıyla (getDisplayMedia) bu sekmeyi, varsa
 * mikrofonla birlikte kaydeder ve bitince .webm olarak indirir. Hiçbir şey
 * sunucuya gönderilmez; kayıt yalnızca kullanıcının bilgisayarına iner.
 */

const MIME_TYPES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];

export function canRecord() {
  return Boolean(navigator.mediaDevices?.getDisplayMedia && window.MediaRecorder);
}

export function createRecorder({ onState }) {
  const r = { recorder: null, chunks: [], streams: [], audioCtx: null, startedAt: 0, fileName: '' };

  function cleanup() {
    for (const s of r.streams) for (const t of s.getTracks()) t.stop();
    r.streams = [];
    r.audioCtx?.close();
    r.audioCtx = null;
    r.recorder = null;
  }

  function download() {
    const blob = new Blob(r.chunks, { type: 'video/webm' });
    r.chunks = [];
    if (!blob.size) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = r.fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  /** Kayıt başlatır. @returns {Promise<{ok:boolean, mic?:boolean, error?:string}>} */
  async function start(name = 'ders') {
    if (r.recorder) return { ok: true };
    if (!canRecord()) return { ok: false, error: 'Bu tarayıcı ekran kaydını desteklemiyor.' };
    let screen;
    try {
      screen = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser', frameRate: 30 },
        audio: true,
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
      });
    } catch (e) {
      return { ok: false, error: e?.name === 'NotAllowedError' ? 'Kayıt iptal edildi.' : `Kayıt başlatılamadı (${e?.message ?? e}).` };
    }
    r.streams.push(screen);
    let mic = null;
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      r.streams.push(mic);
    } catch { mic = null; }

    // Sekme sesi ve mikrofon tek ses izinde birleşir.
    const audioSources = [screen, mic].filter(s => s?.getAudioTracks().length);
    let audioTracks = [];
    if (audioSources.length > 1) {
      r.audioCtx = new AudioContext();
      const dest = r.audioCtx.createMediaStreamDestination();
      for (const s of audioSources) r.audioCtx.createMediaStreamSource(s).connect(dest);
      audioTracks = dest.stream.getAudioTracks();
    } else if (audioSources.length === 1) {
      audioTracks = audioSources[0].getAudioTracks();
    }
    const stream = new MediaStream([...screen.getVideoTracks(), ...audioTracks]);
    const mimeType = MIME_TYPES.find(t => MediaRecorder.isTypeSupported(t)) ?? '';
    r.recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
    r.chunks = [];
    const stamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '');
    r.fileName = `${name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'ders'}-kayit-${stamp}.webm`;
    r.recorder.addEventListener('dataavailable', e => { if (e.data.size) r.chunks.push(e.data); });
    r.recorder.addEventListener('stop', () => {
      download();
      cleanup();
      onState({ recording: false });
    });
    // Kullanıcı tarayıcının "Paylaşımı durdur" düğmesine basarsa kayıt biter.
    screen.getVideoTracks()[0]?.addEventListener('ended', () => stop());
    r.recorder.start(1000);
    r.startedAt = Date.now();
    onState({ recording: true, mic: Boolean(mic), startedAt: r.startedAt });
    return { ok: true, mic: Boolean(mic) };
  }

  function stop() {
    if (r.recorder && r.recorder.state !== 'inactive') r.recorder.stop();
  }

  return {
    start,
    stop,
    get recording() { return Boolean(r.recorder); },
    get startedAt() { return r.startedAt; },
  };
}
