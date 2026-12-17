// Runs before first paint so the page never flashes the wrong theme or colors.
// app.js keeps 'hb-look' up to date with the site's colors (and any holiday) for both modes.
(function () {
  var saved = null, look = null;
  try { saved = localStorage.getItem('hb-theme'); look = JSON.parse(localStorage.getItem('hb-look') || 'null'); } catch (e) { /* ignore */ }
  var theme = saved || (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  var root = document.documentElement;
  root.setAttribute('data-theme', theme);
  if (look && look.vars && look.vars[theme]) {
    for (var k in look.vars[theme]) if (/^--[a-z-]+$/.test(k)) root.style.setProperty(k, look.vars[theme][k]);
    if (look.holiday) root.setAttribute('data-holiday', look.holiday);
  }
})();
