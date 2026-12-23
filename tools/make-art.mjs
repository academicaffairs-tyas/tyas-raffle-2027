// 產生羊年剪紙素材（assets/ram.svg、assets/clouds.svg）：node tools/make-art.mjs
// 羊毛的捲度與祥雲用同一種螺旋，這是整套視覺的共同語彙。
import fs from 'node:fs';
const RED = '#C2181F', LACQUER = '#8E0F16', GOLD = '#F6C453', WOOL = '#FFF6E6', PEACH = '#F59E8B', INK = '#4A070B';
const f = (n) => n.toFixed(1);
/** 阿基米德螺旋：由外往內捲。 */
function spiral(cx, cy, r0, r1, turns, start, dir = 1) {
  const n = Math.ceil(turns * 26);
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n, r = r0 + (r1 - r0) * t, a = start + dir * t * turns * 2 * Math.PI;
    return `${i ? 'L' : 'M'}${f(cx + r * Math.cos(a))} ${f(cy + r * Math.sin(a))}`;
  }).join('');
}
const line = (d, c, w, x = '') => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${x}/>`;

function ram() {
  const cx = 142, cy = 104, puffs = [];
  for (let i = 0; i < 13; i++) {
    const a = (i / 13) * 2 * Math.PI + 0.12;
    puffs.push(`<circle cx="${f(cx + 57 * Math.cos(a))}" cy="${f(cy + 37 * Math.sin(a))}" r="${i % 2 ? 19 : 21}"/>`);
  }
  const leg = (x, back) => `<path d="M${x} 138h13v44a4 4 0 0 1-4 4h-7a4 4 0 0 1-4-4z" fill="${back ? '#F3DFC4' : WOOL}"/><path d="M${x - 1} 177h15v8a5 5 0 0 1-5 5h-5a5 5 0 0 1-5-5z" fill="${INK}"/>`;
  const horn = spiral(92, 66, 27, 5, 1.42, 2.75, 1);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 236 194">
<g>${leg(113, 1)}${leg(173, 1)}${leg(98)}${leg(158)}</g>
<g fill="${WOOL}"><circle cx="214" cy="92" r="12"/><ellipse cx="${cx}" cy="${cy}" rx="60" ry="42"/>${puffs.join('')}</g>
${[[131, 86, 13, 0.4, 1], [163, 79, 15, 2.2, -1], [193, 101, 13, 3.4, 1], [133, 124, 14, 1.2, -1], [170, 125, 13, 0.2, 1]].map(([x, y, r, s, d]) => line(spiral(x, y, r, 2.5, 1.55, s, d), RED, 4.6)).join('')}
<path d="M66 46C48 44 34 58 27 78c-6 17-9 30-3 38 7 9 23 9 34 0 14-11 28-28 29-44 1-15-7-25-21-26z" fill="${PEACH}"/>
<path d="M24 101c-3 7-3 12 0 15 7 9 23 9 34 0 4-3 8-7 11-11-13 5-31 5-45-4z" fill="${WOOL}"/>
<g fill="${WOOL}"><circle cx="55" cy="48" r="10"/><circle cx="68" cy="38" r="13"/><circle cx="86" cy="33" r="13"/><circle cx="103" cy="38" r="12"/></g>
${line('M39 77q6-7 13 0', INK, 4)}${line('M31 104q3 3 6 1', INK, 3.2)}${line('M36 112q8 4 15-1', INK, 3)}
<circle cx="55" cy="91" r="6.5" fill="${RED}" opacity=".55"/>
<path d="M76 92c4 9 14 17 25 16 0-10-9-19-19-21z" fill="${PEACH}" stroke="${LACQUER}" stroke-width="2.5" stroke-linejoin="round"/>
${line(horn, LACQUER, 16)}${line(horn, GOLD, 11.5)}${line(horn, LACQUER, 11.5, 'style="stroke-linecap:butt" stroke-dasharray="2 10.5"')}

</svg>`;
}
function clouds() { // 可左右無縫接續
  const W = 360, H = 120, base = [[0, 78, 46], [62, 60, 40], [118, 76, 44], [180, 50, 50], [244, 74, 42], [302, 58, 42], [360, 78, 46]];
  const scroll = [[62, 62, 25, 0.3, 1], [180, 54, 32, 2.9, -1], [302, 60, 27, 0.3, 1], [121, 84, 19, 2.8, -1], [244, 82, 19, 0.4, 1]];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><g fill="${LACQUER}">${base.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}"/>`).join('')}<path d="M0 78H${W}V${H}H0z"/></g>${scroll.map(([x, y, r, s, d]) => line(spiral(x, y, r, 4, 1.6, s, d), RED, 5)).join('')}</svg>`;
}
fs.writeFileSync('assets/ram.svg', ram());
fs.writeFileSync('assets/clouds.svg', clouds());
