// Drawings used on more than one screen. Place them with <i data-art="name"></i>.
// Colours come from the CSS variables in style.css.

const slats = (xs, y1, y2) => xs.map((x, i) => `<path d="M${x} ${y1[i]}V${y2[i]}"/>`).join('');

const mascot = `
<svg class="mascot" viewBox="0 0 280 440" aria-hidden="true">
  <g stroke="var(--ink)" stroke-width="8" stroke-linecap="round" stroke-linejoin="round">
    <ellipse cx="140" cy="416" rx="74" ry="17" fill="var(--plum)"/>
    <path d="M140 408V300" stroke-width="26"/>
    <path d="M140 406V300" stroke="var(--steel)" stroke-width="11"/>
    <g class="mascot-head">
      <path d="M48 168C48 18 232 18 232 168" fill="none" stroke-width="27"/>
      <path d="M48 168C48 18 232 18 232 168" fill="none" stroke="var(--red)" stroke-width="12"/>
      <rect x="58" y="44" width="164" height="258" rx="70" fill="var(--mustard)"/>
      <path d="M84 98C92 78 104 68 118 63" fill="none" stroke="#fff" stroke-width="9" opacity=".75"/>
      <g stroke-width="7">
        ${slats([104, 128, 152, 176], [84, 72, 72, 84], [102, 102, 102, 102])}
        ${slats([104, 128, 152, 176], [250, 250, 250, 250], [268, 282, 282, 268])}
      </g>
      <path d="M58 116H222V232H58Z" fill="var(--paper)"/>
      <rect x="28" y="130" width="36" height="84" rx="17" fill="var(--red)"/>
      <rect x="216" y="130" width="36" height="84" rx="17" fill="var(--red)"/>
      <g class="mascot-eyes" stroke-width="6">
        <ellipse cx="111" cy="157" rx="19" ry="24" fill="#fff"/>
        <ellipse cx="169" cy="157" rx="19" ry="24" fill="#fff"/>
        <g class="mascot-pupils" fill="var(--ink)" stroke="none">
          <circle cx="115" cy="160" r="10"/><circle cx="165" cy="160" r="10"/>
          <circle cx="119" cy="155" r="3.5" fill="#fff"/><circle cx="169" cy="155" r="3.5" fill="#fff"/>
        </g>
      </g>
      <path class="mascot-smile" d="M112 198Q140 220 168 198" fill="none" stroke-width="7"/>
      <g class="mascot-mouth" stroke-width="6">
        <ellipse cx="140" cy="204" rx="25" ry="19" fill="#7a1430"/>
        <path d="M122 213Q140 198 158 213Q140 227 122 213Z" fill="#ff7d87" stroke="none"/>
      </g>
    </g>
  </g>
</svg>`;

const holes = [0, 72, 144, 216, 288]
  .map((a) => `<circle cx="50" cy="23" r="11" transform="rotate(${a} 50 50)" fill="var(--plum)"/>`)
  .join('');
const reel = `
<svg class="reel" viewBox="0 0 100 100" aria-hidden="true">
  <g stroke="var(--ink)" stroke-width="4.5" stroke-linejoin="round">
    <circle cx="50" cy="50" r="46" fill="var(--steel)"/>
    ${holes}
    <circle cx="50" cy="50" r="8" fill="var(--red)"/>
  </g>
</svg>`;

const antenna = `
<svg class="antenna" viewBox="0 0 200 70" aria-hidden="true">
  <g stroke="var(--ink)" stroke-linecap="round">
    <path d="M92 66L40 12M108 66L166 20" stroke-width="9"/>
    <path d="M92 66L40 12M108 66L166 20" stroke="var(--steel)" stroke-width="3"/>
    <circle cx="40" cy="12" r="8" fill="var(--mustard)" stroke-width="5"/>
    <circle cx="166" cy="20" r="8" fill="var(--mustard)" stroke-width="5"/>
    <path d="M70 70A30 24 0 0 1 130 70Z" fill="var(--plum)" stroke-width="5"/>
  </g>
</svg>`;

const icon = (body) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const teeth = [0, 45, 90, 135]
  .map((a) => `<rect x="10" y="1" width="4" height="22" rx="1" transform="rotate(${a} 12 12)"/>`)
  .join('');

const ART = {
  mascot,
  reel,
  antenna,
  back: icon('<path d="M14 4L5 12L14 20V15H20V9H14Z"/>'),
  next: icon('<path d="M10 4L19 12L10 20V15H4V9H10Z"/>'),
  ear: icon('<path d="M4 9V15H8L14 20V4L8 9Z"/><path d="M17 8.5Q19.500 12 17 15.500M19.500 6Q23.500 12 19.500 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'),
  play: icon('<path d="M6 3.500L20 12L6 20.500Z"/>'),
  pause: icon('<path d="M5 4H10V20H5ZM14 4H19V20H14Z"/>'),
  gear: icon(`${teeth}<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.500" fill="var(--hole, var(--mustard))"/>`),
  wide: icon('<path d="M3 3H10V6H6V10H3ZM14 3H21V10H18V6H14ZM3 14H6V18H10V21H3ZM18 14H21V21H14V18H18Z"/>'),
};

export const art = (name) => ART[name];

export function placeArt(root = document) {
  for (const node of root.querySelectorAll('[data-art]')) node.outerHTML = ART[node.dataset.art];
}
