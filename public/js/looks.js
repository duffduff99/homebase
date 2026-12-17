// Accent colors and holiday themes. Shared by the browser (to pick and apply a look) and the
// server (to check settings), so nothing here touches the page when it's imported.
//
// Holidays use the visitor's own local date. To change one, edit its entry below: `days(year)`
// returns the first and last day it's shown, `accent` is the main color and `glow` tints the
// top of the page in dark mode (light mode derives its own from the accent).

export const DEFAULT_ACCENT = '#f5b544';
const DARK_BG = '#0d121d';
const LIGHT_BG = '#eef1f6';

// Month is 1-12 here, to keep the table readable.
const d = (y, m, day) => new Date(y, m - 1, day);
const addDays = (date, n) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Easter Sunday (Gregorian), by the Meeus/Jones/Butcher method. */
export function easterSunday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, e = Math.floor(b / 4), f = b % 4;
  const g = Math.floor((b + 8) / 25), h = (19 * a + b - e - Math.floor((b - g + 1) / 3) + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * f + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return d(y, month, day);
}

/** US Thanksgiving: the fourth Thursday of November. */
export function thanksgiving(y) {
  const first = d(y, 11, 1);
  return addDays(first, ((4 - first.getDay() + 7) % 7) + 21);
}

export const HOLIDAYS = [
  {
    key: 'newyear', name: 'New Year', when: 'Dec 31 – Jan 2', accent: '#f2c14e', glow: '#2b2752',
    days: (y) => [[d(y, 1, 1), d(y, 1, 2)], [d(y, 12, 31), d(y, 12, 31)]],
    greeting: () => 'Happy New Year! 🎉',
  },
  {
    key: 'valentines', name: "Valentine's Day", when: 'Feb 10 – 14', accent: '#ff6b9a', glow: '#4a1f37',
    days: (y) => [[d(y, 2, 10), d(y, 2, 14)]],
    greeting: (t) => (t.getDate() === 14 ? "Happy Valentine's Day 💕" : "Valentine's week 💕"),
  },
  {
    key: 'stpatricks', name: "St. Patrick's Day", when: 'Mar 15 – 17', accent: '#3ecf7a', glow: '#143a29',
    days: (y) => [[d(y, 3, 15), d(y, 3, 17)]],
    greeting: () => "Happy St. Patrick's Day ☘️",
  },
  {
    key: 'easter', name: 'Easter', when: 'Thursday – Easter Sunday', accent: '#c39bff', glow: '#33284f',
    days: (y) => { const e = easterSunday(y); return [[addDays(e, -3), e]]; },
    greeting: (t) => (sameDay(t, easterSunday(t.getFullYear())) ? 'Happy Easter! 🐣' : 'Easter weekend 🐣'),
  },
  {
    key: 'july4', name: 'Fourth of July', when: 'Jul 1 – 4', accent: '#ff5d5d', glow: '#1c2e66',
    days: (y) => [[d(y, 7, 1), d(y, 7, 4)]],
    greeting: () => 'Happy Fourth of July 🎆',
  },
  {
    key: 'halloween', name: 'Halloween', when: 'Oct 24 – 31', accent: '#ff8a1f', glow: '#3b1c52',
    days: (y) => [[d(y, 10, 24), d(y, 10, 31)]],
    greeting: (t) => (t.getDate() === 31 ? 'Happy Halloween! 🎃' : 'Spooky season 🎃'),
  },
  {
    key: 'thanksgiving', name: 'Thanksgiving', when: 'Monday – Saturday of Thanksgiving week', accent: '#e4892f', glow: '#3f2916',
    days: (y) => { const t = thanksgiving(y); return [[addDays(t, -3), addDays(t, 2)]]; },
    greeting: (t) => (sameDay(t, thanksgiving(t.getFullYear())) ? 'Happy Thanksgiving! 🦃' : 'Thanksgiving week 🦃'),
  },
  {
    key: 'christmas', name: 'Christmas and winter', when: 'Dec 1 – 26 (with light snowfall)', accent: '#ef4f57', glow: '#113d2b',
    days: (y) => [[d(y, 12, 1), d(y, 12, 26)]],
    greeting: (t) => (t.getDate() === 24 || t.getDate() === 25 ? 'Merry Christmas! 🎄' : 'Happy holidays ❄️'),
    effect: 'snow',
  },
];

/** The holiday showing on `date`, or null. `settings` is the site's theme settings. */
export function activeHoliday(date = new Date(), settings = {}) {
  if (settings.holidays === false) return null;
  const off = new Set(settings.off || []);
  const day = d(date.getFullYear(), date.getMonth() + 1, date.getDate());
  for (const hd of HOLIDAYS) {
    if (off.has(hd.key)) continue;
    if (hd.days(day.getFullYear()).some(([a, b]) => day >= a && day <= b)) return hd;
  }
  return null;
}

// ---------- color math ----------

function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function hex([r, g, b]) {
  return '#' + [r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
}
/** `t` of the way from a to b. */
export function mix(a, b, t) {
  const x = rgb(a), y = rgb(b);
  return hex(x.map((v, i) => v + (y[i] - v) * t));
}
function luminance(c) {
  const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
/** Move `c` toward `to` until it reads against `bg` (WCAG AA for text). */
function readable(c, bg, to) {
  let out = c;
  for (let t = 0.1; contrast(out, bg) < 4.5 && t <= 1; t += 0.1) out = mix(c, to, t);
  return out;
}

/**
 * CSS variables for a look. `mode` is 'dark' or 'light'. Returns {} for the stock look, so the
 * stylesheet's own colors apply.
 */
export function lookVars({ accent, glow, tint } = {}, mode = 'dark') {
  const vars = {};
  if (accent) {
    vars['--accent'] = accent;
    vars['--accent-text'] = mode === 'dark' ? readable(accent, DARK_BG, '#ffffff') : readable(accent, '#ffffff', '#000000');
    vars['--on-accent'] = contrast(accent, '#ffffff') >= contrast(accent, DARK_BG) ? '#ffffff' : DARK_BG;
  }
  if (glow || (tint && accent)) {
    vars['--glow'] = mode === 'dark' ? (glow || mix(DARK_BG, accent, 0.28)) : mix('#ffffff', accent, 0.22);
    if (mode === 'light') vars['--bg'] = mix(LIGHT_BG, accent, 0.05);
  }
  return vars;
}

/** What to show today: the colors, plus the holiday's greeting and effect if one is on. */
export function currentLook(settings = {}, date = new Date(), previewKey = null) {
  const hd = previewKey ? HOLIDAYS.find((x) => x.key === previewKey) : activeHoliday(date, settings);
  if (hd) {
    return { holiday: hd.key, greeting: hd.greeting(date), effect: hd.effect || null, colors: { accent: hd.accent, glow: hd.glow } };
  }
  return { holiday: null, greeting: '', effect: null, colors: { accent: settings.accent || null, tint: !!settings.tint } };
}
