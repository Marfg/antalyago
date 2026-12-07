/**
 * core/analysisSearch.js — SGF Editörü AI analizi için PUCT araması.
 *
 * Robot aramasından (core/robotSearch.js) farkı: güç sınırı yoktur, yapraklar
 * toplu (batch) değerlendirilir, her aday için kazanma oranı, puan farkı ve
 * ana varyasyon (PV) döner. Saf: `evaluateBatch(positions)` dışarıdan gelir,
 * Node'da sahte ağla test edilir.
 *
 * evaluateBatch → [{ policy: Float32Array(n+1, son eleman pas),
 *                    winrate: sıradaki oyuncu için 0..1,
 *                    lead: sıradaki oyuncu için puan farkı,
 *                    ownership?: Float32Array(n), siyah + }]
 *
 * Dışarı verilen bütün değerler SİYAH açısındandır: winrate siyahın kazanma
 * olasılığı, lead siyahın önde olduğu puan.
 */
import { playStone } from './goAI.js?v=2026-11-05.robot';

const C_PUCT = 1.1;
const FPU_REDUCTION = 0.25;
const SCORE_WEIGHT = 0.3;
const VIRTUAL_LOSS = 1;
const PV_DEPTH = 12;

/** Sıradaki oyuncu açısından fayda: kazanma oranı + biraz puan. */
function utility(winrate, lead, size) {
  return (2 * winrate - 1) + SCORE_WEIGHT * (2 / Math.PI) * Math.atan(lead / size);
}

function nextPosition(pos, point) {
  const color = pos.toPlay;
  const history = [...pos.history, { color, point }].slice(-5);
  // Merdiven girdileri için 1 ve 2 hamle önceki tahtalar.
  const prevGrids = [pos.grid, pos.prevGrids?.[0] ?? pos.grid];
  if (point < 0) return { ...pos, ko: -1, toPlay: 3 - color, history, prevGrids };
  const result = playStone(pos, color, point % pos.size, (point / pos.size) | 0);
  return result && { ...pos, grid: result.grid, ko: result.ko, toPlay: 3 - color, history, prevGrids };
}

function newNode(pos, parent, point, prior) {
  // u: bu düğüme gelen oyuncu (ebeveynin sırası) açısından fayda toplamı
  return { pos, parent, point, prior, edges: null, n: 0, u: 0, bw: 0, bl: 0, vl: 0, pending: false, ev: null, dead: false };
}

function expand(node, ev) {
  const { pos } = node;
  const total = pos.size * pos.size;
  const edges = [];
  let sum = 0;
  for (let point = 0; point < total; point++) {
    if (pos.grid[point] || point === pos.ko) continue;
    const p = ev.policy[point];
    if (p < 1e-5) continue;
    edges.push(newNode(null, node, point, p));
    sum += p;
  }
  edges.push(newNode(null, node, -1, ev.policy[total]));
  sum += ev.policy[total];
  for (const e of edges) e.prior /= sum || 1;
  edges.sort((a, b) => b.prior - a.prior);
  node.edges = edges;
  node.ev = ev;
}

/** Siyah açısından değerleri ve fayda yayılımını köke kadar işler. */
function backup(leaf, ev) {
  const toPlay = leaf.pos.toPlay;
  const blackWin = toPlay === 1 ? ev.winrate : 1 - ev.winrate;
  const blackLead = toPlay === 1 ? ev.lead : -ev.lead;
  const blackUtil = utility(blackWin, blackLead, leaf.pos.size);
  for (let n = leaf; n; n = n.parent) {
    n.n += 1;
    n.bw += blackWin;
    n.bl += blackLead;
    // Düğüme gelen oyuncu = ebeveynin sırası; kökte anlamsız ama zararsız.
    const mover = n.parent ? n.parent.pos.toPlay : 3 - n.pos.toPlay;
    n.u += mover === 1 ? blackUtil : -blackUtil;
  }
}

function select(node) {
  const sqrtN = Math.sqrt(Math.max(1, node.n + node.vl));
  let visitedPrior = 0;
  for (const e of node.edges) if (e.n) visitedPrior += e.prior;
  // Hiç bakılmamış hamle için temkinli değer (KataGo'daki FPU azaltması).
  const parentQ = node.n ? -node.u / node.n : 0;   // düğümün kendi sırası açısından
  const fpu = parentQ - FPU_REDUCTION * Math.sqrt(visitedPrior);
  let best = null, bestScore = -Infinity;
  for (const e of node.edges) {
    if (e.dead) continue;
    const visits = e.n + e.vl;
    const q = visits ? (e.u - e.vl) / visits : fpu;
    const score = q + C_PUCT * e.prior * sqrtN / (1 + visits);
    if (score > bestScore) { bestScore = score; best = e; }
  }
  return best;
}

/** Bir yaprak seçer, yol boyunca sanal kayıp ekler. Seçilemezse null. */
function descend(root) {
  let node = root;
  const path = [root];
  while (node.edges) {
    const edge = select(node);
    if (!edge) break;
    if (!edge.pos) {
      edge.pos = nextPosition(node.pos, edge.point);
      if (!edge.pos) { edge.dead = true; continue; }   // intihar: bu hamle yok
    }
    node = edge;
    path.push(node);
    if (node.pending) { node = null; break; }           // aynı yaprak bu partide zaten bekliyor
  }
  for (const n of path) n.vl += VIRTUAL_LOSS;
  if (!node || node.edges) {                             // ya bekleyen yaprak ya da çıkmaz
    for (const n of path) n.vl -= VIRTUAL_LOSS;
    return null;
  }
  node.pending = true;
  return { leaf: node, path };
}

function bestChild(node) {
  let best = null;
  for (const e of node.edges ?? []) if (e.n && (!best || e.n > best.n)) best = e;
  return best;
}

function xy(point, size) {
  return point < 0 ? { pass: true } : { x: point % size, y: (point / size) | 0 };
}

/** Kök çocuklarından okunur sonuç. */
export function summarize(root) {
  const size = root.pos.size;
  const moves = (root.edges ?? [])
    .filter(e => e.n > 0)
    .sort((a, b) => b.n - a.n || b.prior - a.prior)
    .map((e, order) => {
      const pv = [];
      for (let n = e; n && pv.length < PV_DEPTH; n = bestChild(n)) pv.push(xy(n.point, size));
      return {
        ...xy(e.point, size), order, visits: e.n, prior: e.prior,
        winrate: e.bw / e.n, lead: e.bl / e.n, pv,
      };
    });
  return {
    visits: root.n,
    winrate: root.n ? root.bw / root.n : 0.5,
    lead: root.n ? root.bl / root.n : 0,
    rawWinrate: root.ev ? (root.pos.toPlay === 1 ? root.ev.winrate : 1 - root.ev.winrate) : 0.5,
    rawLead: root.ev ? (root.pos.toPlay === 1 ? root.ev.lead : -root.ev.lead) : 0,
    ownership: root.ev?.ownership ?? null,
    moves,
  };
}

/**
 * @param {object} position  bkz. core/kataFeatures.js
 * @param {(ps:object[])=>Promise<object[]>} evaluateBatch
 * @param {{maxVisits?:number, batch?:number, shouldStop?:()=>boolean, onUpdate?:(r:object)=>void, updateEvery?:number}} [o]
 * @returns {Promise<object>} summarize() çıktısı
 */
export async function analyzePosition(position, evaluateBatch, {
  maxVisits = 400, batch = 8, shouldStop = () => false, onUpdate = null, updateEvery = 250,
} = {}) {
  const root = newNode(position, null, -2, 1);
  const [rootEv] = await evaluateBatch([position]);
  expand(root, rootEv);
  backup(root, rootEv);
  let lastUpdate = Date.now();
  while (root.n < maxVisits && !shouldStop()) {
    const picks = [];
    const want = Math.min(batch, maxVisits - root.n);
    for (let tries = 0; picks.length < want && tries < want * 3; tries++) {
      const p = descend(root);
      if (p) picks.push(p);
    }
    if (!picks.length) break;                            // ağaç tükendi (çok küçük konum)
    const evs = await evaluateBatch(picks.map(p => p.leaf.pos));
    picks.forEach(({ leaf, path }, i) => {
      for (const n of path) n.vl -= VIRTUAL_LOSS;
      leaf.pending = false;
      expand(leaf, evs[i]);
      backup(leaf, evs[i]);
    });
    if (onUpdate && Date.now() - lastUpdate >= updateEvery) {
      lastUpdate = Date.now();
      onUpdate(summarize(root));
    }
  }
  return summarize(root);
}

/**
 * Bir hamlenin kaybı: hamleyi yapan oyuncu açısından kazanma oranı düşüşü.
 * @param {'black'|'white'} mover
 * @param {number} before  hamleden önceki konumda siyahın kazanma oranı
 * @param {number} after   hamleden sonraki konumda siyahın kazanma oranı
 */
export function winrateLoss(mover, before, after) {
  return mover === 'black' ? before - after : after - before;
}
