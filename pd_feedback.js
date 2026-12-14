/* Geo Explorer beta feedback button (pd_feedback.js)

   Adds a "Beta feedback" button to the page. Testers can pick a type, write a
   note, take a screenshot of the page (and draw on it to point at the problem),
   paste or attach their own images, then send. Submissions go to a Google Apps
   Script web app, which adds a row to the feedback Sheet and saves screenshots
   to Drive.

   Configure per build with, before this script:
     <script>window.PD_FEEDBACK = { client: 'Level Lifts' };</script>

   Only page details are sent (tool, page, browser, screen size). Uploaded
   datasets are never sent, but a screenshot shows whatever is on screen, which
   the form tells the tester. */
(function () {
  'use strict';
  if (window.__pdFeedback) return;
  window.__pdFeedback = true;

  // Apps Script web app address (Deploy > Manage deployments > Web app URL).
  var FEEDBACK_URL = 'https://script.google.com/macros/s/AKfycbz4Z-WnFNiYEjljIBxMpO6KbQW4QfUqKMEqTY-Qir6zTHGW7XklHQhvLGRj13WEaxBKog/exec';

  var cfg = window.PD_FEEDBACK || {};
  var url = cfg.url || FEEDBACK_URL;
  var H2C = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
  var MAX_IMAGES = 4;
  var images = [];   // { name, dataUrl }

  var css = '' +
    '#pdfb-btn{position:fixed;right:16px;bottom:30px;z-index:99980;display:flex;align-items:center;gap:7px;padding:9px 14px;' +
    'background:#4c565c;color:#fff;border:none;border-radius:22px;font:600 13px "DM Sans",Roboto,system-ui,sans-serif;' +
    'box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer}' +
    '#pdfb-btn:hover{background:#3b4348}' +
    '#pdfb-btn .dot{width:8px;height:8px;border-radius:50%;background:#aec90b}' +
    '#pdfb-wrap{position:fixed;inset:0;z-index:99995;background:rgba(15,23,42,.45);display:none;align-items:center;justify-content:center;' +
    'font:13px "DM Sans",Roboto,system-ui,sans-serif;color:#1f2933}' +
    '#pdfb-card{background:#fff;border-radius:14px;width:min(520px,94vw);max-height:92vh;overflow:auto;box-shadow:0 20px 50px rgba(0,0,0,.35)}' +
    '#pdfb-card .hd{display:flex;align-items:center;justify-content:space-between;padding:16px 20px;background:#4c565c;color:#fff;border-radius:14px 14px 0 0}' +
    '#pdfb-card .hd b{font-size:15px}#pdfb-card .hd span{font-size:11px;opacity:.8;display:block;margin-top:2px}' +
    '#pdfb-card .x{background:none;border:none;color:#fff;font-size:22px;cursor:pointer;line-height:1}' +
    '#pdfb-card .bd{padding:16px 20px 20px}' +
    '#pdfb-card label.l{display:block;font-size:11px;font-weight:600;color:#6b7280;margin:12px 0 5px;text-transform:uppercase;letter-spacing:.03em}' +
    '#pdfb-types{display:flex;gap:6px;flex-wrap:wrap}' +
    '#pdfb-types button{padding:6px 12px;border:1px solid #d1d5db;background:#fff;border-radius:16px;cursor:pointer;font:inherit}' +
    '#pdfb-types button.on{background:#aec90b;border-color:#8aa009;color:#1f2933;font-weight:600}' +
    '#pdfb-card textarea,#pdfb-card input[type=text],#pdfb-card input[type=email]{width:100%;box-sizing:border-box;padding:9px 11px;' +
    'border:1px solid #d1d5db;border-radius:8px;font:inherit;resize:vertical}' +
    '#pdfb-card textarea{min-height:96px}' +
    '#pdfb-card .row{display:flex;gap:8px}#pdfb-card .row>*{flex:1}' +
    '#pdfb-shots{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}' +
    '#pdfb-shots .t{position:relative;width:92px;height:62px;border-radius:6px;overflow:hidden;border:1px solid #d1d5db;cursor:pointer;background:#f3f4f6}' +
    '#pdfb-shots .t img{width:100%;height:100%;object-fit:cover}' +
    '#pdfb-shots .t button{position:absolute;top:2px;right:2px;width:18px;height:18px;border-radius:50%;border:none;background:rgba(0,0,0,.6);color:#fff;font-size:11px;cursor:pointer;line-height:18px;padding:0}' +
    '#pdfb-card .tools{display:flex;gap:6px;flex-wrap:wrap}' +
    '#pdfb-card .sm{padding:7px 11px;border:1px solid #d1d5db;background:#f9fafb;border-radius:8px;cursor:pointer;font:inherit;font-size:12px}' +
    '#pdfb-card .sm:hover{border-color:#9ca3af}' +
    '#pdfb-card .hint{font-size:11px;color:#6b7280;margin-top:6px;line-height:1.45}' +
    '#pdfb-send{margin-top:16px;width:100%;padding:11px;background:#aec90b;border:none;border-radius:8px;font-weight:600;font-size:14px;font-family:inherit;color:#1f2933;cursor:pointer}' +
    '#pdfb-send:disabled{opacity:.6;cursor:default}' +
    '#pdfb-msg{margin-top:10px;font-size:12px}' +
    '#pdfb-ed{position:fixed;inset:0;z-index:99997;background:rgba(15,23,42,.85);display:none;flex-direction:column;align-items:center;justify-content:center;gap:10px}' +
    '#pdfb-ed canvas{max-width:94vw;max-height:80vh;background:#fff;border-radius:6px;cursor:crosshair;touch-action:none}' +
    '#pdfb-ed .bar{display:flex;gap:8px}' +
    '#pdfb-ed .bar button{padding:8px 14px;border-radius:8px;border:none;font:600 13px "DM Sans",Roboto,system-ui,sans-serif;cursor:pointer}' +
    '#pdfb-ed p{color:#e5e7eb;font:12px system-ui,sans-serif;margin:0}';

  function el(tag, attrs, html) {
    var e = document.createElement(tag);
    for (var k in (attrs || {})) e.setAttribute(k, attrs[k]);
    if (html != null) e.innerHTML = html;
    return e;
  }
  function $(id) { return document.getElementById(id); }

  function toolName() {
    var p = location.pathname.split('/').filter(Boolean);
    var f = p[p.length - 1] || 'index.html';
    if (f === 'index.html' && p[p.length - 2] === 'profile-tool') f = 'profile-tool';
    var names = {
      'index.html': 'Launcher', 'customer-map.html': 'Customer Location Map',
      'overlap-map.html': 'Customer and Location Mapper', 'local-coverage.html': 'Local Coverage Map',
      'hnw-finder.html': 'HNW Area Finder', 'dwelling-explorer.html': 'Dwelling Explorer',
      'profile-tool': 'Profile and Lookalike Finder', 'profile-tool.html': 'Profile and Lookalike Finder',
      'brand-map.html': 'Brand Opportunity Mapper', 'postcode-expander.html': 'Postcode Expander'
    };
    return names[f] || document.title || f;
  }

  function build() {
    var st = el('style'); st.textContent = css; document.head.appendChild(st);

    var btn = el('button', { id: 'pdfb-btn', type: 'button', title: 'Tell us what works, what does not, and what you would like' },
      '<span class="dot"></span>Beta feedback');
    btn.onclick = open;
    document.body.appendChild(btn);

    var wrap = el('div', { id: 'pdfb-wrap' });
    wrap.innerHTML =
      '<div id="pdfb-card" role="dialog" aria-label="Beta feedback">' +
      '<div class="hd"><div><b>Beta feedback</b><span id="pdfb-where"></span></div><button class="x" type="button" aria-label="Close">&times;</button></div>' +
      '<div class="bd">' +
      '<label class="l">What kind of feedback?</label>' +
      '<div id="pdfb-types">' +
      ['Bug', 'Idea', 'Confusing', 'Question', 'Love it'].map(function (t, i) {
        return '<button type="button" data-t="' + t + '"' + (i === 0 ? ' class="on"' : '') + '>' + t + '</button>';
      }).join('') + '</div>' +
      '<label class="l" for="pdfb-text">What happened, or what would help?</label>' +
      '<textarea id="pdfb-text" placeholder="e.g. I uploaded my orders file and the conversion rate looked too high for the North West"></textarea>' +
      '<label class="l">Screenshots</label>' +
      '<div class="tools">' +
      '<button type="button" class="sm" id="pdfb-snap">📸 Screenshot this page</button>' +
      '<button type="button" class="sm" id="pdfb-attach">📎 Attach image</button>' +
      '<input type="file" id="pdfb-file" accept="image/*" multiple style="display:none">' +
      '</div>' +
      '<div id="pdfb-shots"></div>' +
      '<div class="hint">Click a screenshot to draw on it. You can also paste an image (Ctrl+V or Cmd+V). Screenshots show whatever is on screen, so check nothing private is visible.</div>' +
      '<div class="row"><div><label class="l" for="pdfb-name">Your name</label><input type="text" id="pdfb-name"></div>' +
      '<div><label class="l" for="pdfb-email">Email (optional)</label><input type="email" id="pdfb-email"></div></div>' +
      '<button type="button" id="pdfb-send">Send feedback</button>' +
      '<div id="pdfb-msg"></div>' +
      '</div></div>';
    document.body.appendChild(wrap);

    var ed = el('div', { id: 'pdfb-ed' });
    ed.innerHTML = '<p>Draw on the screenshot to point at the problem</p><canvas id="pdfb-canvas"></canvas>' +
      '<div class="bar"><button type="button" id="pdfb-ed-undo" style="background:#e5e7eb">Undo</button>' +
      '<button type="button" id="pdfb-ed-cancel" style="background:#e5e7eb">Cancel</button>' +
      '<button type="button" id="pdfb-ed-done" style="background:#aec90b">Done</button></div>';
    document.body.appendChild(ed);

    wrap.querySelector('.x').onclick = close;
    wrap.addEventListener('mousedown', function (e) { if (e.target === wrap) close(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && wrap.style.display === 'flex' && ed.style.display !== 'flex') close();
    });
    $('pdfb-types').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      Array.prototype.forEach.call(this.children, function (c) { c.classList.toggle('on', c === b); });
    });
    $('pdfb-snap').onclick = snap;
    $('pdfb-attach').onclick = function () { $('pdfb-file').click(); };
    $('pdfb-file').onchange = function () { addFiles(this.files); this.value = ''; };
    $('pdfb-send').onclick = send;
    wrap.addEventListener('paste', function (e) {
      var items = (e.clipboardData && e.clipboardData.items) || [];
      var files = [];
      for (var i = 0; i < items.length; i++) if (items[i].type.indexOf('image') === 0) files.push(items[i].getAsFile());
      if (files.length) { e.preventDefault(); addFiles(files); }
    });
    wrap.addEventListener('dragover', function (e) { e.preventDefault(); e.stopPropagation(); });
    wrap.addEventListener('drop', function (e) {
      e.preventDefault(); e.stopPropagation();
      var f = Array.prototype.filter.call(e.dataTransfer.files || [], function (x) { return /^image\//.test(x.type); });
      if (f.length) addFiles(f);
    });

    try {
      var me = JSON.parse(localStorage.getItem('pdfb_me') || '{}');
      $('pdfb-name').value = me.n || ''; $('pdfb-email').value = me.e || '';
    } catch (e) {}
  }

  function open() {
    $('pdfb-where').textContent = (cfg.client ? cfg.client + ' · ' : '') + toolName();
    $('pdfb-msg').textContent = '';
    $('pdfb-wrap').style.display = 'flex';
    setTimeout(function () { $('pdfb-text').focus(); }, 30);
  }
  function close() { $('pdfb-wrap').style.display = 'none'; }

  function msg(text, ok) {
    var m = $('pdfb-msg');
    m.textContent = text;
    m.style.color = ok === true ? '#3f6212' : ok === false ? '#b91c1c' : '#6b7280';
  }

  // ── Images ───────────────────────────────────────────────────────────────
  /* Downscale and JPEG-compress so a submission stays small. */
  function shrink(canvasOrImg, maxW) {
    var w = canvasOrImg.width || canvasOrImg.naturalWidth, h = canvasOrImg.height || canvasOrImg.naturalHeight;
    var s = Math.min(1, (maxW || 1600) / w);
    var c = document.createElement('canvas');
    c.width = Math.round(w * s); c.height = Math.round(h * s);
    var x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.drawImage(canvasOrImg, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.75);
  }

  function addImage(dataUrl, name) {
    if (images.length >= MAX_IMAGES) { msg('Up to ' + MAX_IMAGES + ' images per message.', false); return; }
    images.push({ name: name, dataUrl: dataUrl });
    renderShots();
  }

  function addFiles(files) {
    Array.prototype.forEach.call(files, function (f) {
      if (!f || !/^image\//.test(f.type)) return;
      var r = new FileReader();
      r.onload = function () {
        var img = new Image();
        img.onload = function () { addImage(shrink(img), f.name || 'image.jpg'); };
        img.src = r.result;
      };
      r.readAsDataURL(f);
    });
  }

  function renderShots() {
    var box = $('pdfb-shots');
    box.innerHTML = '';
    images.forEach(function (im, i) {
      var t = el('div', { 'class': 't', title: 'Click to draw on it' });
      t.innerHTML = '<img alt=""><button type="button" title="Remove">&times;</button>';
      t.querySelector('img').src = im.dataUrl;
      t.querySelector('button').onclick = function (e) { e.stopPropagation(); images.splice(i, 1); renderShots(); };
      t.onclick = function () { annotate(i); };
      box.appendChild(t);
    });
  }

  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = function () { rej(new Error('load failed')); };
      document.head.appendChild(s);
    });
  }

  function snap() {
    var wrap = $('pdfb-wrap'), btn = $('pdfb-btn');
    msg('Taking screenshot…');
    var ready = window.html2canvas ? Promise.resolve() : loadScript(H2C);
    ready.then(function () {
      wrap.style.display = 'none'; btn.style.display = 'none';
      return new Promise(function (r) { setTimeout(r, 120); });
    }).then(function () {
      return window.html2canvas(document.body, {
        useCORS: true, logging: false, backgroundColor: '#ffffff',
        x: window.scrollX, y: window.scrollY,
        width: window.innerWidth, height: window.innerHeight,
        windowWidth: document.documentElement.clientWidth,
        windowHeight: document.documentElement.clientHeight,
        scale: Math.min(window.devicePixelRatio || 1, 1.5),
        ignoreElements: function (n) { return n.id === 'pdfb-wrap' || n.id === 'pdfb-btn' || n.id === 'pdfb-ed' || n.id === 'pd-drop-banner'; }
      });
    }).then(function (canvas) {
      wrap.style.display = 'flex'; btn.style.display = '';
      addImage(shrink(canvas), 'screenshot.jpg');
      msg('Screenshot added. Click it to draw on it.', true);
    }).catch(function () {
      wrap.style.display = 'flex'; btn.style.display = '';
      msg('Could not take a screenshot here. Use your own screenshot tool and paste or attach it instead.', false);
    });
  }

  // ── Draw on a screenshot ────────────────────────────────────────────────
  function annotate(i) {
    var ed = $('pdfb-ed'), cv = $('pdfb-canvas'), ctx = cv.getContext('2d');
    var base = new Image(), strokes = [], cur = null;
    base.onload = function () {
      cv.width = base.naturalWidth; cv.height = base.naturalHeight;
      redraw(); ed.style.display = 'flex';
    };
    base.src = images[i].dataUrl;
    function redraw() {
      ctx.drawImage(base, 0, 0);
      ctx.strokeStyle = '#ef4444'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(3, cv.width / 300);
      strokes.forEach(function (s) {
        ctx.beginPath();
        s.forEach(function (p, k) { k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); });
        ctx.stroke();
      });
    }
    function pt(e) {
      var r = cv.getBoundingClientRect();
      return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height];
    }
    cv.onpointerdown = function (e) { cur = [pt(e)]; strokes.push(cur); cv.setPointerCapture(e.pointerId); };
    cv.onpointermove = function (e) { if (cur) { cur.push(pt(e)); redraw(); } };
    cv.onpointerup = cv.onpointercancel = function () { cur = null; };
    $('pdfb-ed-undo').onclick = function () { strokes.pop(); redraw(); };
    $('pdfb-ed-cancel').onclick = function () { ed.style.display = 'none'; };
    $('pdfb-ed-done').onclick = function () {
      images[i].dataUrl = cv.toDataURL('image/jpeg', 0.8);
      ed.style.display = 'none'; renderShots();
    };
  }

  // ── Send ────────────────────────────────────────────────────────────────
  function send() {
    var text = $('pdfb-text').value.trim();
    if (!text && !images.length) { msg('Add a note or a screenshot first.', false); return; }
    if (!url) {
      msg('Feedback is not connected yet. Please email your note and screenshots to your Pratt Digital contact.', false);
      return;
    }
    var typeBtn = document.querySelector('#pdfb-types button.on');
    var name = $('pdfb-name').value.trim(), email = $('pdfb-email').value.trim();
    try { localStorage.setItem('pdfb_me', JSON.stringify({ n: name, e: email })); } catch (e) {}
    var payload = {
      client: cfg.client || '',
      tool: toolName(),
      page: location.pathname,
      url: location.href.split('#')[0],
      type: typeBtn ? typeBtn.getAttribute('data-t') : '',
      message: text,
      name: name,
      email: email,
      browser: navigator.userAgent,
      screen: window.innerWidth + 'x' + window.innerHeight,
      sentAt: new Date().toISOString(),
      images: images
    };
    var b = $('pdfb-send');
    b.disabled = true; msg('Sending…');
    // text/plain keeps this a "simple" request, which Apps Script accepts
    // without a CORS preflight. The response is opaque, so a network error is
    // the only failure we can see.
    fetch(url, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) })
      .then(function () {
        b.disabled = false;
        $('pdfb-text').value = ''; images = []; renderShots();
        msg('Thanks, your feedback has been sent.', true);
        setTimeout(function () { if ($('pdfb-msg').textContent.indexOf('Thanks') === 0) close(); }, 1800);
      })
      .catch(function () {
        b.disabled = false;
        msg('Could not send just now. Check your connection and try again.', false);
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build); else build();
})();
