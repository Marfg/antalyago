/**
 * core/scratchBoard.js — ağaca dokunmayan karalama tahtası.
 *
 * Sınıf Sahnesi'nde (tahta/presenter.js) tahtaya tıklayınca canlı varyasyon
 * burada oynanır: kurallar geçerlidir, ama hamleler SGF ağacına yazılmaz.
 */

import { applyMove, isValidMove } from './ruleEngine.js?v=2026-11-05.robot';

export class ScratchBoard {
  constructor(board, nextColor) {
    this.start = { board: board.clone(), nextColor };
    this.reset();
  }

  reset() {
    this.board = this.start.board.clone();
    this.board.koPoint = this.start.board.koPoint ? { ...this.start.board.koPoint } : null;
    this.nextColor = this.start.nextColor;
    this.lastMove = null;
    this.numbers = new Map();
    this.moveNumber = 0;
  }

  /** @returns {{ok:boolean, reason?:string, captured?:object[]}} */
  play(x, y) {
    const color = this.nextColor;
    const check = isValidMove(this.board, x, y, color);
    if (!check.valid) return { ok: false, reason: check.reason };
    const res = applyMove(this.board, x, y, color);
    this.board = res.newState;
    for (const c of res.captured) this.numbers.delete(`${c.x},${c.y}`);
    this.moveNumber++;
    this.numbers.set(`${x},${y}`, this.moveNumber);
    this.lastMove = { color, x, y };
    this.nextColor = color === 'black' ? 'white' : 'black';
    return { ok: true, captured: res.captured };
  }
}
