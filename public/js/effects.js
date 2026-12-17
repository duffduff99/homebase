// Seasonal effects. Light on purpose: a few dozen flakes, drawn at most 30 times a second, paused
// while the tab is hidden or an artifact is open, and never shown with "reduce motion" turned on.

export function startSnow() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
  const canvas = document.createElement('canvas');
  canvas.className = 'fx-layer';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(canvas);
  const ctx = canvas.getContext('2d');
  let w = 0, h = 0, dpr = 1;
  const resize = () => {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    w = window.innerWidth; h = window.innerHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  const count = w < 720 ? 28 : 55;
  const flakes = Array.from({ length: count }, () => ({
    x: Math.random() * w, y: Math.random() * h, r: 0.8 + Math.random() * 2.2,
    speed: 0.25 + Math.random() * 0.55, drift: Math.random() * Math.PI * 2, sway: 0.3 + Math.random() * 0.6,
  }));
  let raf = 0, last = 0, stopped = false;
  const frame = (now) => {
    if (stopped) return;
    raf = requestAnimationFrame(frame);
    if (now - last < 33) return;
    const dt = last ? Math.min(3, (now - last) / 16.7) : 1;
    last = now;
    ctx.clearRect(0, 0, w, h);
    if (document.body.classList.contains('viewing')) return;
    const dark = document.documentElement.dataset.theme !== 'light';
    ctx.fillStyle = dark ? 'rgba(255,255,255,0.55)' : 'rgba(120,140,170,0.45)';
    ctx.beginPath();
    for (const f of flakes) {
      f.y += f.speed * dt;
      f.drift += 0.01 * dt;
      f.x += Math.sin(f.drift) * f.sway * 0.3 * dt;
      if (f.y > h + 4) { f.y = -4; f.x = Math.random() * w; }
      if (f.x > w + 4) f.x = -4; else if (f.x < -4) f.x = w + 4;
      ctx.moveTo(f.x + f.r, f.y);
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
    }
    ctx.fill();
  };
  const onVis = () => {
    cancelAnimationFrame(raf);
    if (!document.hidden && !stopped) { last = 0; raf = requestAnimationFrame(frame); }
  };
  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', onVis);
  raf = requestAnimationFrame(frame);
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', resize);
    document.removeEventListener('visibilitychange', onVis);
    canvas.remove();
  };
}
