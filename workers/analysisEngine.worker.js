/**
 * workers/analysisEngine.worker.js — SGF Editörü AI analizi.
 *
 * Robotla aynı KataGo ağı (b10c128, TensorFlow.js), ama güç sınırı yok:
 * konumlar toplu değerlendirilir, arama istenen ziyarete kadar sürer.
 * Klasik worker: TensorFlow.js importScripts ister, saf çekirdek dinamik import ile gelir.
 *
 * Gelen: { type:'EVAL', id, positions }                → hızlı tarama (arama yok)
 *        { type:'SEARCH', id, position, maxVisits }     → derin analiz
 *        { type:'STOP', id }                            → aramayı bitir
 * Giden: { type:'PROGRESS', fraction }  model inerken
 *        { type:'READY', ok, backend?, error? }
 *        { type:'EVAL_RESULT', id, ok, results:[{winrate, lead}] }   siyah açısından
 *        { type:'UPDATE', id, result } / { type:'DONE', id, ok, result?, error? }
 */
importScripts('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.21.0/dist/tf.min.js');

const MODEL_URL = new URL('../model/b10c128-s1141046784-d204142634/model.json', self.location.href).href;
const OUTPUTS = ['swa_model/policy_output', 'swa_model/value_output', 'swa_model/miscvalues_output', 'swa_model/ownership_output'];
const EVAL_BATCH = 24;
const LEAD_SCALE = 20;   // model sürüm 8: miscvalues[2] × 20 = puan farkı (sıradaki oyuncu açısından)

const tools = Promise.all([
  import('../core/kataFeatures.js?v=2026-11-05.robot'),
  import('../core/analysisSearch.js?v=2026-12-08.ai'),
]);
let model = null;
let queue = Promise.resolve();
const stopped = new Set();

/** Konumları tek seferde ağdan geçirir. */
async function evaluateBatch(positions, { ownership = true } = {}) {
  const [f] = await tools;
  const n = positions.length;
  const bin = new Float32Array(n * f.NET_POINTS * f.NET_CHANNELS);
  const global = new Float32Array(n * f.NET_GLOBALS);
  positions.forEach((p, i) => {
    const inputs = f.buildInputs(p);
    bin.set(inputs.bin, i * f.NET_POINTS * f.NET_CHANNELS);
    global.set(inputs.global, i * f.NET_GLOBALS);
  });
  const binT = tf.tensor(bin, [n, f.NET_POINTS, f.NET_CHANNELS]);
  const globalT = tf.tensor(global, [n, f.NET_GLOBALS]);
  let outputs;
  try {
    outputs = await model.executeAsync({ 'swa_model/bin_inputs': binT, 'swa_model/global_inputs': globalT }, OUTPUTS);
    const [policy, value, misc, own] = await Promise.all(outputs.map(t => t.data()));
    const policyStride = 2 * (f.NET_POINTS + 1);
    const miscStride = misc.length / n;
    return positions.map((p, i) => ({
      policy: f.readPolicy(policy.subarray(i * policyStride, i * policyStride + f.NET_POINTS + 1), p.size),
      winrate: f.readWinrate(value.subarray(i * 3, i * 3 + 3)),
      lead: misc[i * miscStride + 2] * LEAD_SCALE,
      ownership: ownership ? f.readOwnership(own.subarray(i * f.NET_POINTS, (i + 1) * f.NET_POINTS), p.size, p.toPlay) : null,
    }));
  } finally {
    tf.dispose([binT, globalT, ...(outputs || [])]);
  }
}

async function runEval({ id, positions }) {
  const results = [];
  for (let i = 0; i < positions.length; i += EVAL_BATCH) {
    if (stopped.has(id)) break;
    const chunk = positions.slice(i, i + EVAL_BATCH);
    const evs = await evaluateBatch(chunk, { ownership: false });
    chunk.forEach((p, k) => {
      const ev = evs[k];
      results.push({
        winrate: p.toPlay === 1 ? ev.winrate : 1 - ev.winrate,
        lead: p.toPlay === 1 ? ev.lead : -ev.lead,
      });
    });
    self.postMessage({ type: 'EVAL_PROGRESS', id, done: results.length, total: positions.length });
  }
  stopped.delete(id);
  self.postMessage({ type: 'EVAL_RESULT', id, ok: true, results });
}

async function runSearch({ id, position, maxVisits }) {
  const [, search] = await tools;
  const post = (type, result) => {
    const transfer = result.ownership ? [result.ownership.buffer] : [];
    self.postMessage({ type, id, ok: true, result }, transfer);
  };
  const result = await search.analyzePosition(position, evaluateBatch, {
    maxVisits,
    batch: 8,
    shouldStop: () => stopped.has(id),
    onUpdate: r => post('UPDATE', { ...r, ownership: r.ownership?.slice() ?? null }),
  });
  stopped.delete(id);
  post('DONE', result);
}

async function warmUp() {
  const [f] = await tools;
  const inputs = {
    'swa_model/bin_inputs': tf.zeros([8, f.NET_POINTS, f.NET_CHANNELS]),
    'swa_model/global_inputs': tf.zeros([8, f.NET_GLOBALS]),
  };
  const outputs = await model.executeAsync(inputs, OUTPUTS);
  await Promise.all(outputs.map(tensor => tensor.data()));
  tf.dispose([...Object.values(inputs), ...outputs]);
}

async function load() {
  try {
    tf.env().set('WEBGL_USE_SHAPES_UNIFORMS', true);
    try { await tf.setBackend('webgl'); await tf.ready(); } catch { await tf.setBackend('cpu'); await tf.ready(); }
    model = await tf.loadGraphModel(MODEL_URL, {
      onProgress: fraction => self.postMessage({ type: 'PROGRESS', fraction }),
    });
    await warmUp();
    self.postMessage({ type: 'READY', ok: true, backend: tf.getBackend() });
  } catch (error) {
    self.postMessage({ type: 'READY', ok: false, error: error.message });
  }
}

self.addEventListener('message', ({ data }) => {
  // STOP sıraya girmez: süren aramayı bir sonraki partide bitirir.
  if (data.type === 'STOP') { stopped.add(data.id); return; }
  queue = queue.then(() => {
    if (!model) throw new Error('Model hazır değil');
    if (stopped.has(data.id)) { stopped.delete(data.id); throw new Error('durduruldu'); }
    return data.type === 'EVAL' ? runEval(data) : runSearch(data);
  }).catch(error => {
    self.postMessage({ type: data.type === 'EVAL' ? 'EVAL_RESULT' : 'DONE', id: data.id, ok: false, error: error.message });
  });
});

load();
