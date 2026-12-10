/* Videsi ambience: day / night look from the real sunrise & sunset in Kitchener, plus gentle live-weather effects.
   Weather + daylight come from Open-Meteo (free, no key). Nothing else on the page changes. */
(function () {
  var LAT = 43.4516, LON = -80.4925;
  var root = document.documentElement;
  var qs = new URLSearchParams(location.search);
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  var css = 'html[data-sky="day"]{--bg:#f8f2e4;--bg2:#f1e8d4;--card:#fffaf0;--ink:#1f2a22;--muted:#5b6558;--gold:#a8812f;--gold2:#8a6a22;--line:rgba(168,129,47,.32);color-scheme:light}\nhtml[data-sky="day"] nav{background:rgba(250,245,233,.92)}\nhtml[data-sky="day"] .cater{background:linear-gradient(rgba(250,245,233,.88),rgba(250,245,233,.92)),var(--bg2)}\nhtml[data-sky="day"] .vc figcaption{background:linear-gradient(transparent,rgba(250,245,233,.88))}\nhtml[data-sky="day"] .stage{background:#efe5cf}\nhtml[data-sky="day"] .stage .pg{background:#efe5cf}\nhtml[data-sky="day"] .jt{background:#f8f2e4}\nhtml[data-sky="day"] .jbox{background:rgba(250,245,233,.94)}\nhtml[data-sky="day"] .rv-c{background:rgba(250,245,233,.6)}\nhtml[data-sky="day"] .rv-form textarea,html[data-sky="day"] .rv-form input{background:rgba(250,245,233,.7)}\nhtml[data-sky="day"] .vsnd{background:rgba(250,245,233,.75)}\nhtml[data-sky="day"] .roomvid .snd{background:rgba(250,245,233,.78)}' + `
html,body,nav,section,.card{transition:background-color .9s ease,color .9s ease,border-color .9s ease}
html[data-sky="day"] .hero{background:radial-gradient(ellipse 70% 60% at 78% 30%,rgba(255,214,140,.35),transparent 70%),var(--bg)}
html[data-sky="day"] img{filter:none}
#vsky{position:fixed;inset:0;pointer-events:none;z-index:15}
#vglow{position:fixed;inset:0;pointer-events:none;z-index:14;opacity:0;transition:opacity 1.2s}
html[data-wx="sun"][data-sky="day"] #vglow{opacity:1;background:radial-gradient(circle at 88% -6%,rgba(255,220,150,.55),rgba(255,220,150,.12) 28%,transparent 55%)}
html[data-sky="day"][data-season="winter"] #vglow{opacity:1;background:radial-gradient(ellipse 90% 50% at 50% -10%,rgba(205,225,240,.45),transparent 65%)}
html[data-sky="day"][data-season="summer"] #vglow{opacity:1;background:radial-gradient(circle at 85% -8%,rgba(255,205,120,.5),rgba(255,205,120,.1) 32%,transparent 60%)}
html[data-sky="day"][data-season="spring"] #vglow{opacity:1;background:radial-gradient(ellipse 80% 50% at 20% -10%,rgba(230,240,200,.4),transparent 65%)}
html[data-sky="day"][data-season="fall"] #vglow{opacity:1;background:radial-gradient(ellipse 80% 50% at 80% -10%,rgba(240,180,110,.38),transparent 65%)}
html[data-sky="day"][data-season="winter"]{--bg:#f6f3ec;--bg2:#eceae2}
html[data-sky="day"][data-season="summer"]{--bg:#faf1dc;--bg2:#f3e6c8}
html[data-sky="night"] #vglow{opacity:1;background:radial-gradient(ellipse 60% 40% at 50% 110%,rgba(207,169,85,.10),transparent 70%)}
#vwx{position:fixed;left:50%;bottom:18px;transform:translate(-50%,20px);opacity:0;z-index:40;display:flex;align-items:center;gap:10px;max-width:min(92vw,560px);
  padding:10px 14px 10px 16px;border:1px solid var(--line);border-radius:40px;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(10px);
  color:var(--ink);font:400 13.5px/1.35 var(--body);box-shadow:0 10px 30px rgba(0,0,0,.25);transition:opacity .6s,transform .6s}
#vwx.on{opacity:1;transform:translate(-50%,0)}
#vwx b{color:var(--gold2);font-weight:500;white-space:nowrap}
#vwx a{color:var(--gold2);text-decoration:none;border-bottom:1px solid var(--line);white-space:nowrap}
#vwx button{background:none;border:0;color:var(--muted);font-size:18px;line-height:1;cursor:pointer;padding:4px 6px;min-width:32px;min-height:32px}
#vwx svg{flex:none;width:20px;height:20px;stroke:var(--gold2);fill:none;stroke-width:1.6;stroke-linecap:round}
#vprev{position:fixed;top:76px;right:12px;z-index:60;background:#111;color:#fff;border-radius:12px;padding:10px;font:12px system-ui;display:grid;gap:6px;box-shadow:0 8px 24px rgba(0,0,0,.4)}
#vprev b{font-weight:600} #vprev div{display:flex;gap:4px;flex-wrap:wrap}
#vprev button{border:1px solid #555;background:#222;color:#fff;border-radius:8px;padding:6px 9px;cursor:pointer;font:12px system-ui}
#vprev button.on{background:#cfa955;color:#111;border-color:#cfa955}
@media (max-width:600px){#vwx{bottom:12px;font-size:12.5px}}
`;
  var st = document.createElement('style'); st.id = 'videsi-ambience'; st.textContent = css; document.head.appendChild(st);

  // ---------- state ----------
  var state = { sky: null, wx: 'clear', temp: null };
  function guessSky() { var h = new Date().getHours(); return (h >= 7 && h < 17) ? 'day' : 'night'; }
  function setSky(s) { state.sky = s; root.setAttribute('data-sky', s); var m = document.querySelector('meta[name=theme-color]'); if (m) m.content = s === 'day' ? '#f8f2e4' : '#0b1f15'; if (cv) startFx(); }
  function setWx(w) { state.wx = w; root.setAttribute('data-wx', w); startFx(); banner(); }
  var mo = new Date().getMonth();
  var season = qs.get('season') || (mo === 11 || mo < 2 ? 'winter' : mo < 5 ? 'spring' : mo < 8 ? 'summer' : 'fall');
  root.setAttribute('data-season', season);
  setSky(qs.get('sky') || guessSky());
  root.setAttribute('data-wx', 'clear');

  function wxFromCode(c) {
    if (c == null) return 'clear';
    if ([71,73,75,77,85,86].indexOf(c) > -1) return 'snow';
    if ([51,53,55,56,57,61,63,65,66,67,80,81,82,95,96,99].indexOf(c) > -1) return 'rain';
    if ([45,48].indexOf(c) > -1) return 'fog';
    if (c === 0 || c === 1) return 'sun';
    return 'clouds';
  }

  // ---------- live data ----------
  function load() {
    if (qs.get('sky') || qs.get('wx')) { if (qs.get('wx')) setWx(qs.get('wx')); else setWx('clear'); return; }
    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + LAT + '&longitude=' + LON +
      '&current=temperature_2m,weather_code,is_day&timezone=America%2FToronto';
    fetch(url).then(function (r) { return r.json(); }).then(function (d) {
      var c = d.current || {};
      state.temp = typeof c.temperature_2m === 'number' ? Math.round(c.temperature_2m) : null;
      setSky(c.is_day === 1 ? 'day' : 'night');
      var w = wxFromCode(c.weather_code);
      if (w === 'sun' && c.is_day !== 1) w = 'stars';
      setWx(w);
    }).catch(function () { setWx(state.sky === 'night' ? 'stars' : 'clear'); });
  }

  // ---------- gentle particles ----------
  var cv, ctx, parts = [], lights = [], raf, W, H, dpr;
  function size() { dpr = Math.min(2, window.devicePixelRatio || 1); W = innerWidth; H = innerHeight; cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
  function startFx() {
    if (!cv) {
      var g = document.createElement('div'); g.id = 'vglow'; document.body.appendChild(g);
      cv = document.createElement('canvas'); cv.id = 'vsky'; cv.setAttribute('aria-hidden', 'true'); document.body.appendChild(cv);
      ctx = cv.getContext('2d'); size(); addEventListener('resize', function () { size(); startFx(); });
      if (reduce) addEventListener('scroll', function () { draw(0); }, { passive: true });
    }
    cancelAnimationFrame(raf); parts = []; ctx.clearRect(0, 0, W, H);
    var w = state.wx, n = W < 700 ? 0.6 : 1;
    if (w === 'snow') for (var i = 0; i < 70 * n; i++) parts.push({ x: Math.random() * W, y: Math.random() * H, r: 1 + Math.random() * 2.6, s: .3 + Math.random() * .8, d: Math.random() * 6.28 });
    else if (w === 'rain') for (var j = 0; j < 80 * n; j++) parts.push({ x: Math.random() * W, y: Math.random() * H, l: 10 + Math.random() * 14, s: 7 + Math.random() * 6 });
    else if (w === 'stars') for (var k = 0; k < 45 * n; k++) parts.push({ x: Math.random() * W, y: Math.random() * H * .7, r: .4 + Math.random() * 1.1, p: Math.random() * 6.28 });
    if (state.sky === 'night') { lights = []; var gn = Math.round(W / 34); for (var q = 0; q <= gn; q++) { var x = q / gn * W; lights.push({ x: x, y: 128 + 18 * Math.sin(q / gn * Math.PI * 3) ** 2, p: Math.random() * 6.28, c: q % 3 }); } }
    else lights = [];
    if (!parts.length && !lights.length) return;
    if (reduce) { draw(0); return; }
    var t0 = performance.now();
    (function loop(t) { draw((t - t0) / 1000); raf = requestAnimationFrame(loop); })(t0);
  }
  function draw(t) {
    ctx.clearRect(0, 0, W, H);
    if (lights.length && scrollY < 500) {
      var fade = 1 - scrollY / 500, cols = ['255,214,140', '255,190,110', '255,232,180'];
      ctx.strokeStyle = 'rgba(207,169,85,' + (.25 * fade).toFixed(2) + ')'; ctx.lineWidth = 1; ctx.beginPath();
      lights.forEach(function (l, i) { i ? ctx.lineTo(l.x, l.y) : ctx.moveTo(l.x, l.y); }); ctx.stroke();
      lights.forEach(function (l) {
        var a = (.55 + .35 * Math.sin(t * 1.6 + l.p)) * fade, g = ctx.createRadialGradient(l.x, l.y + 4, 0, l.x, l.y + 4, 14);
        g.addColorStop(0, 'rgba(' + cols[l.c] + ',' + a.toFixed(2) + ')'); g.addColorStop(1, 'rgba(' + cols[l.c] + ',0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(l.x, l.y + 4, 14, 0, 6.28); ctx.fill();
        ctx.fillStyle = 'rgba(255,240,205,' + Math.min(1, a + .2).toFixed(2) + ')'; ctx.beginPath(); ctx.arc(l.x, l.y + 4, 2.2, 0, 6.28); ctx.fill();
      });
    }
    var day = state.sky === 'day', w = state.wx;
    if (w === 'snow') {
      ctx.fillStyle = day ? 'rgba(150,160,170,.55)' : 'rgba(255,255,255,.75)';
      parts.forEach(function (p) {
        if (!reduce) { p.y += p.s; p.x += Math.sin(t * .8 + p.d) * .35; if (p.y > H + 5) { p.y = -5; p.x = Math.random() * W; } }
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.28); ctx.fill();
      });
    } else if (w === 'rain') {
      ctx.strokeStyle = day ? 'rgba(90,110,130,.28)' : 'rgba(200,215,230,.28)'; ctx.lineWidth = 1;
      parts.forEach(function (p) {
        if (!reduce) { p.y += p.s; p.x -= p.s * .12; if (p.y > H) { p.y = -p.l; p.x = Math.random() * (W + 60); } }
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.l * .12, p.y + p.l); ctx.stroke();
      });
    } else if (w === 'stars') {
      parts.forEach(function (p) {
        var a = .25 + .45 * (0.5 + 0.5 * Math.sin(t * 1.3 + p.p));
        ctx.fillStyle = 'rgba(255,240,200,' + a.toFixed(2) + ')'; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.28); ctx.fill();
      });
    }
  }

  // ---------- small weather note ----------
  var ICON = {
    snow: '<svg viewBox="0 0 24 24"><path d="M12 2v20M4 6l16 12M20 6L4 18"/></svg>',
    rain: '<svg viewBox="0 0 24 24"><path d="M7 15a5 5 0 1 1 9.6-2A4 4 0 1 1 17 21H8"/><path d="M8 22l1-2M12 22l1-2"/></svg>',
    sun: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5"/></svg>',
    moon: '<svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>',
    cloud: '<svg viewBox="0 0 24 24"><path d="M7 18a5 5 0 1 1 9.6-2A4 4 0 1 1 17 22H8"/></svg>'
  };
  function banner() {
    try { if (sessionStorage.getItem('vwxClosed') === state.wx) return; } catch (e) {}
    var w = state.wx, t = state.temp, cold = t != null && t <= 5, temp = t != null ? t + '°C in Kitchener · ' : '';
    var msg, link = '<a href="/order.html">Order now</a>', ic = ICON.cloud;
    if (w === 'snow') { ic = ICON.snow; msg = 'Snowy out? Warm up with hot Adrak Chai and a Matka Biryani.'; }
    else if (w === 'rain') { ic = ICON.rain; msg = 'Rainy day? Stay dry, order online and pick it up hot.'; }
    else if (w === 'sun') { ic = ICON.sun; msg = cold ? 'Bright and chilly. Fresh naan from the tandoor is waiting.' : 'Beautiful day in Kitchener. Come dine with us on King St.'; link = '<a href="/#reserve">Book a table</a>'; }
    else if (w === 'stars') { ic = ICON.moon; msg = 'Dinner tonight? Matka curries, live naan and good company.'; link = '<a href="/#reserve">Book a table</a>'; }
    else { msg = cold ? 'Cozy weather for Matka Curries and Dal.' : 'Matka Biryani weather, every weather.'; }
    var el = document.getElementById('vwx');
    if (!el) { el = document.createElement('div'); el.id = 'vwx'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.innerHTML = ic + '<span><b>' + temp + '</b>' + msg + ' ' + link + '</span><button aria-label="Close">×</button>';
    el.querySelector('button').onclick = function () { el.classList.remove('on'); try { sessionStorage.setItem('vwxClosed', state.wx); } catch (e) {} };
    setTimeout(function () { el.classList.add('on'); }, 1200);
  }

  // ---------- preview buttons (only with ?preview=1) ----------
  function preview() {
    var p = document.createElement('div'); p.id = 'vprev';
    p.innerHTML = '<b>Preview</b><div data-k="sky"><button>day</button><button>night</button></div><div data-k="wx"><button>sun</button><button>clouds</button><button>rain</button><button>snow</button><button>stars</button></div><div data-k="season"><button>winter</button><button>spring</button><button>summer</button><button>fall</button></div>';
    p.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.parentNode.dataset.k === 'season') { root.setAttribute('data-season', b.textContent); season = b.textContent; }
      else if (b.parentNode.dataset.k === 'sky') setSky(b.textContent); else { try { sessionStorage.removeItem('vwxClosed'); } catch (x) {} setWx(b.textContent); }
      mark();
    });
    function mark() { p.querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', b.textContent === state.sky || b.textContent === state.wx || b.textContent === season); }); }
    document.body.appendChild(p); setTimeout(mark, 1500); setInterval(mark, 2000);
  }

  function go() { load(); if (qs.get('preview')) preview(); setInterval(load, 15 * 60 * 1000); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
})();
