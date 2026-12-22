/**
 * views/tournament/avatar.js
 *
 * Takma ad ("renk + hayvan") için avatar. Hayvan avatarın kendisi, renk
 * çerçevesi olur; böylece 256 takma ad 16 hayvan görseliyle ayrışır.
 * Görseller assets/turnuva/avatar/ altında (256 px WebP). Görseli olmayan
 * eski hayvanlarda (Şahin, Atmaca, Martı) emoji kullanılır.
 */

export const COLOR_HEX = {
  Kızıl: '#c0392b', Mavi: '#2f6fd6', Yeşil: '#2e9e5b', Sarı: '#e6b800',
  Mor: '#8e5cc4', Turuncu: '#f28c28', Gümüş: '#a7adb5', Altın: '#d4a017',
  Lacivert: '#24346b', Pembe: '#e67fa8', Beyaz: '#f4f4f4', Kara: '#2b2b2b',
  Gri: '#7d7d7d', Turkuaz: '#1fb5b0', Bordo: '#7a1f2b', Bronz: '#a8662b',
};

const EMOJI = {
  Kartal: '🦅', Turna: '🕊️', Tilki: '🦊', Kaplan: '🐯', Yunus: '🐬', Baykuş: '🦉',
  Ceylan: '🦌', Panda: '🐼', Kirpi: '🦔', Kunduz: '🦫', Kaplumbağa: '🐢', Sincap: '🐿️',
  Leylek: '🪿', Vaşak: '🐱', Ahtapot: '🐙', Penguen: '🐧',
  // eski listeden (yalnız önceden atanmış takma adlar için)
  Şahin: '🦅', Atmaca: '🦅', Martı: '🕊️',
};

/** Hayvan adı → assets/turnuva/avatar/ altındaki görsel. */
const IMAGES = {
  Kartal: 'kartal.webp', Turna: 'turna.webp', Tilki: 'tilki.webp', Kaplan: 'kaplan.webp', Yunus: 'yunus.webp',
  Baykuş: 'baykus.webp', Ceylan: 'ceylan.webp', Panda: 'panda.webp', Kirpi: 'kirpi.webp', Kunduz: 'kunduz.webp',
  Kaplumbağa: 'kaplumbaga.webp', Sincap: 'sincap.webp', Leylek: 'leylek.webp', Vaşak: 'vasak.webp',
  Ahtapot: 'ahtapot.webp', Penguen: 'penguen.webp',
};

/** "Lacivert Kunduz" ya da "Lacivert Kunduz 2" → { color, animal }. */
export function parseNick(nick = '') {
  const parts = String(nick).trim().split(/\s+/);
  const [color, animal] = COLOR_HEX[parts[0]] ? parts : [null, parts[0]];
  return { color: COLOR_HEX[color] ? color : null, animal: EMOJI[animal] ? animal : null };
}

/**
 * Kayıtta hayvan seçimi: 16 büyük kart, tek seçim (radyo grubu).
 * Renk sunucuca verilir; burada nötr çerçeve gösterilir.
 */
export function animalPicker(h, animals, selected, onPick) {
  const grid = h('div', { class: 'tn-animals', role: 'radiogroup', 'aria-label': 'Avatarın' });
  const paint = cur => {
    grid.replaceChildren(...animals.map(a => {
      const on = a === cur;
      const b = h('button', { type: 'button', class: `tn-animal${on ? ' on' : ''}`, role: 'radio', 'aria-checked': String(on), 'data-animal': a },
        avatar(h, a, 'md'), h('span', { text: a }));
      b.addEventListener('click', () => { onPick(a); paint(a); });
      return b;
    }));
  };
  paint(selected);
  return grid;
}

/** Avatar öğesi; `h` görünümün öğe kurucusudur. */
export function avatar(h, nick, size = 'md') {
  const { color, animal } = parseNick(nick);
  const ring = color ? COLOR_HEX[color] : 'var(--border)';
  const box = h('span', { class: `tn-avatar tn-avatar-${size}`, style: `--ring:${ring}`, role: 'img', 'aria-label': nick ? `${nick} avatarı` : 'avatar' });
  if (animal && IMAGES[animal]) box.append(h('img', { src: `assets/turnuva/avatar/${IMAGES[animal]}`, alt: '', width: '256', height: '256', decoding: 'async' }));
  else box.textContent = animal ? EMOJI[animal] : '♟';
  return box;
}
