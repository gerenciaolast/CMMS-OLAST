/* CMMS OLAST · aplicación web (HtmlService). Una sola página; todas las llamadas van a api(token, método, argumentos). */
/* global google, localStorage, document, window, location, setTimeout, clearTimeout, FileReader, Image, confirm, URL, Blob */
/* eslint-disable @typescript-eslint/no-unused-vars, @typescript-eslint/no-this-alias -- JS de navegador sin compilar (ES5 con catch(e)) */
(function () {
  'use strict';
  var LOGO = '__LOGO_DATA_URL__'; // build.mjs inserta el logo a color (manual de marca: sobre fondo blanco)
  var START = '';

  // ───────── Etiquetas ─────────
  var STATUS = {
    operational: 'Operativo', operational_restricted: 'Operativo con restricción', out_of_service_maintenance: 'Fuera de servicio · mantenimiento',
    out_of_service_parts: 'Fuera de servicio · espera repuesto', out_of_service_accident: 'Fuera de servicio · siniestro',
    out_of_service_administrative: 'Fuera de servicio · administrativo', reserve: 'Reserva', retired: 'Dado de baja',
  };
  var STATUS_TONE = { operational: 'b-ok', operational_restricted: 'b-warn', reserve: 'b-brand', retired: '' };
  var WO_STATUS = { planned: 'Planificada', scheduled: 'Programada', in_progress: 'En ejecución', on_hold: 'En espera', completed: 'Terminada (por verificar)', closed: 'Cerrada', cancelled: 'Cancelada' };
  var WO_TONE = { planned: '', scheduled: 'b-brand', in_progress: 'b-brand', on_hold: 'b-warn', completed: 'b-ok', closed: '', cancelled: '' };
  var WO_TYPE = { PM: 'Preventivo', INS: 'Inspección', PDM: 'Predictivo', CP: 'Correctivo planificado', CE: 'Correctivo de emergencia', AUX: 'Auxilio vial', SIN: 'Siniestro', MEJ: 'Mejora', CAM: 'Campaña' };
  var PRIORITY = { P1: 'P1 Emergencia', P2: 'P2 Urgente', P3: 'P3 Normal', P4: 'P4 Oportunidad' };
  var PRIORITY_TONE = { P1: 'b-solid-danger', P2: 'b-warn', P3: 'b-brand', P4: '' };
  var HOLD = { REPUESTO: 'Repuesto', PROVEEDOR: 'Proveedor / taller externo', APROBACION: 'Aprobación de presupuesto', TECNICO: 'Sin técnico disponible', VEHICULO: 'Operaciones no libera el vehículo', DIAGNOSTICO: 'Diagnóstico especializado', GARANTIA: 'Garantía' };
  var CONSEQUENCE = { safety_legal: 'Seguridad / legal (no puede operar)', stops_operation: 'Detiene la operación', degraded: 'Opera con restricción / degrada', no_impact: 'Sin impacto inmediato' };
  var CAN_OPERATE = { yes: 'Puede operar', restricted: 'Opera con restricción', no: 'No puede operar' };
  var REQ_STATUS = { new: 'Nuevo', in_review: 'En revisión', approved: 'Aprobado', rejected: 'Rechazado', merged: 'Agrupado' };
  var ACTION = { create: 'OT creada', schedule: 'Programar', start: 'Iniciar trabajo', hold: 'Poner en espera', resume: 'Reanudar', complete: 'Terminar trabajo', reject_verification: 'Rechazar verificación', close: 'Verificar y cerrar', cancel: 'Cancelar OT', import: 'Importada' };
  var PM_TONE = { ok: 'b-ok', upcoming: 'b-brand', due: 'b-warn', overdue: 'b-danger' };
  var RESULT_TONE = { fit: 'b-ok', fit_with_observations: 'b-warn', unfit: 'b-danger' };
  var RESULT = { fit: 'Apto', fit_with_observations: 'Apto con observaciones', unfit: 'NO APTO' };
  var ROLES = { admin: 'Administrador', maintenance_manager: 'Jefe de mantenimiento', planner: 'Planeador', workshop_supervisor: 'Supervisor de taller', technician: 'Técnico', driver: 'Conductor', management: 'Gerencia' };
  var GLOBAL_ROLES = ['admin', 'maintenance_manager', 'management'];
  var SOURCE = { manual: 'Manual', gps: 'GPS Ituran', inspection: 'Inspección', work_order: 'OT', fuel: 'Combustible', import: 'Importación' };

  // ───────── Utilidades ─────────
  var TOKEN_KEY = 'cmms_olast_token';
  var store = {
    get: function () { try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; } },
    set: function (t) { try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch (e) { /* sin almacenamiento */ } },
  };
  var S = { token: store.get(), me: null, cat: null, route: ['inicio'], site: '' };
  var SITE_KEY = 'cmms_olast_site';
  try { S.site = localStorage.getItem(SITE_KEY) || ''; } catch (e) { /* sin almacenamiento */ }
  /** Sedes que puede ver el usuario (todas si su rol es global). */
  function siteLabel() { var x = (S.cat && S.cat.sites || []).filter(function (y) { return y.id === S.site; })[0]; return x ? x.name : ''; }
  function mySites() { return !S.me || !S.cat ? [] : S.me.sites && S.me.sites.length && S.me.role !== 'admin' && GLOBAL_ROLES.indexOf(S.me.role) < 0 ? S.cat.sites.filter(function (x) { return S.me.sites.some(function (y) { return y.id === x.id; }); }) : S.cat.sites; }
  var app = document.getElementById('app');

  function esc(v) { return v == null ? '' : String(v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function km(n) { return n == null || n === '' ? '—' : Number(n).toLocaleString('es-CO') + ' km'; }
  function money(n) { return n == null ? '—' : '$ ' + Math.round(Number(n)).toLocaleString('es-CO'); }
  function day(s) { if (!s) return '—'; var d = new Date(String(s).length === 10 ? s + 'T12:00:00' : s); return isNaN(d) ? esc(s) : d.toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' }); }
  function dt(s) { if (!s) return '—'; var d = new Date(s); return isNaN(d) ? esc(s) : d.toLocaleString('es-CO', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function pct(x) { return x == null ? '—' : Math.round(Number(x) * 100) + ' %'; }
  function badge(text, tone) { return '<span class="badge ' + (tone || '') + '">' + esc(text) + '</span>'; }
  function statusBadge(s) { return badge(STATUS[s] || s, STATUS_TONE[s] == null ? 'b-danger' : STATUS_TONE[s]); }
  function can(p) { return !!S.me && S.me.permissions.indexOf(p) >= 0; }
  function today() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function opts(map, sel, empty) {
    var out = empty != null ? '<option value="">' + esc(empty) + '</option>' : '';
    Object.keys(map).forEach(function (k) { out += '<option value="' + esc(k) + '"' + (k === sel ? ' selected' : '') + '>' + esc(map[k]) + '</option>'; });
    return out;
  }
  function listOpts(list, key, label, sel, empty) {
    var m = {}; (list || []).forEach(function (x) { m[x[key]] = typeof label === 'function' ? label(x) : x[label]; });
    return opts(m, sel, empty);
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function val(sel, root) { var el = $(sel, root); return el ? el.value.trim() : ''; }
  function num(sel, root) { var v = val(sel, root).replace(/[.\s]/g, '').replace(',', '.'); return v === '' ? null : Number(v); }

  var loadingCount = 0;
  function loading(on) {
    loadingCount += on ? 1 : -1;
    var bar = $('#loading');
    if (loadingCount > 0 && !bar) { bar = document.createElement('div'); bar.id = 'loading'; bar.className = 'loading'; document.body.appendChild(bar); }
    if (loadingCount <= 0 && bar) bar.remove();
  }

  /** Llama al servidor. Rechaza con {code, message}. Si la sesión venció, vuelve al ingreso. */
  function call(method, args) {
    return new Promise(function (resolve, reject) {
      loading(true);
      google.script.run
        .withSuccessHandler(function (r) {
          loading(false);
          if (r && r.ok) return resolve(r.data);
          var err = (r && r.error) || { code: 'INTERNAL', message: 'Respuesta inválida del servidor' };
          if (err.code === 'SESSION_EXPIRED') { S.token = null; store.set(null); S.me = null; renderLogin(err.message); }
          reject(err);
        })
        .withFailureHandler(function (e) { loading(false); reject({ code: 'NETWORK', message: 'No hubo conexión con el servidor: ' + (e && e.message ? e.message : e) }); })
        .api(S.token, method, args || {});
    });
  }
  function photo(id) {
    return new Promise(function (resolve) {
      google.script.run.withSuccessHandler(resolve).withFailureHandler(function () { resolve(null); }).photo(S.token, id);
    });
  }

  function toast(msg, tone) {
    var t = document.createElement('div');
    t.className = 'alert ' + (tone || 'ok');
    t.style.cssText = 'position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:70;max-width:min(560px,calc(100% - 32px));box-shadow:0 6px 24px rgba(0,0,0,.15);background:#fff';
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, tone === 'danger' ? 7000 : 4000);
  }
  function fail(e) { toast((e && e.message) || String(e), 'danger'); }

  /** Ventana modal. body: HTML; onOk(root) devuelve una promesa; si resuelve, se cierra. */
  function modal(title, body, okLabel, onOk, danger) {
    var back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = '<div class="modal stack"><div class="row between"><h2 style="margin:0">' + esc(title) + '</h2><button class="btn secondary" data-x aria-label="Cerrar">✕</button></div>'
      + '<div class="stack" data-body>' + body + '</div><div data-err></div>'
      + (onOk ? '<div class="row" style="justify-content:flex-end"><button class="btn secondary" data-x>Cancelar</button><button class="btn' + (danger ? ' danger' : '') + '" data-ok>' + esc(okLabel || 'Guardar') + '</button></div>' : '') + '</div>';
    document.body.appendChild(back);
    var close = function () { back.remove(); };
    $$('[data-x]', back).forEach(function (b) { b.onclick = close; });
    back.addEventListener('click', function (e) { if (e.target === back) close(); });
    var ok = $('[data-ok]', back);
    if (ok) ok.onclick = function () {
      ok.disabled = true;
      $('[data-err]', back).innerHTML = '';
      Promise.resolve().then(function () { return onOk(back); }).then(function (keep) { if (keep !== false) close(); }, function (e) {
        ok.disabled = false;
        $('[data-err]', back).innerHTML = '<div class="alert danger">' + esc((e && e.message) || e) + '</div>';
      });
    };
    var first = $('input, select, textarea', back);
    if (first) setTimeout(function () { first.focus(); }, 50);
    return back;
  }

  /** Reduce una foto a máx. 1280 px en JPG (~200 KB) y la devuelve en base64. */
  function compress(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject({ message: 'No se pudo leer la foto' }); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject({ message: 'El archivo no es una imagen válida' }); };
        img.onload = function () {
          var max = 1280, w = img.width, h = img.height, r = Math.min(1, max / Math.max(w, h));
          var c = document.createElement('canvas'); c.width = Math.round(w * r); c.height = Math.round(h * r);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          var url = c.toDataURL('image/jpeg', 0.72);
          resolve({ name: (file.name || 'foto').replace(/\.[^.]+$/, '') + '.jpg', mimeType: 'image/jpeg', base64: url.split(',')[1], preview: url });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }
  function fileBase64(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onerror = function () { reject({ message: 'No se pudo leer el archivo' }); };
      r.onload = function () { resolve(String(r.result).split(',')[1]); };
      r.readAsDataURL(file);
    });
  }
  /** Campo de fotos (máx. 3). Devuelve un objeto con .list (fotos comprimidas). */
  function photoField(root, sel) {
    var box = $(sel, root), state = { list: [] };
    box.innerHTML = '<label class="photo-btn">📷 Agregar foto (máx. 3)<input type="file" accept="image/*" capture="environment"></label><div class="thumbs" style="margin-top:8px"></div>';
    var input = $('input', box), thumbs = $('.thumbs', box);
    input.onchange = function () {
      var f = input.files && input.files[0];
      input.value = '';
      if (!f) return;
      if (state.list.length >= 3) return toast('Máximo 3 fotos', 'warn');
      compress(f).then(function (p) {
        state.list.push(p);
        thumbs.innerHTML = state.list.map(function (x, i) { return '<img src="' + x.preview + '" alt="Foto ' + (i + 1) + '" title="Tocar para quitar" data-i="' + i + '">'; }).join('');
        $$('img', thumbs).forEach(function (im) { im.onclick = function () { state.list.splice(Number(im.dataset.i), 1); im.remove(); }; });
      }, fail);
    };
    return state;
  }
  function showPhotos(ids, el) {
    if (!ids || !ids.length || !el) return;
    el.innerHTML = '<span class="small muted">Cargando fotos…</span>';
    Promise.all(ids.map(photo)).then(function (urls) {
      el.innerHTML = '<div class="thumbs">' + urls.filter(Boolean).map(function (u) { return '<a href="' + u + '" target="_blank" rel="noopener"><img src="' + u + '" alt="Foto"></a>'; }).join('') + '</div>';
    });
  }

  // ───────── Navegación ─────────
  var MENU = [
    { r: 'inicio', label: 'Inicio', icon: '⌂' },
    { r: 'inspeccion', label: 'Inspección diaria', icon: '✓', perm: 'inspection.perform' },
    { r: 'avisos', label: 'Avisos de falla', icon: '⚠', perm: 'work_request.create' },
    { r: 'flota', label: 'Flota', icon: '🚚', perm: 'vehicle.view' },
    { r: 'preventivo', label: 'Preventivo', icon: '⟳', perm: 'work_order.view' },
    { r: 'planes', label: 'Planes de mantenimiento', icon: '☰', perm: 'pm_plan.manage' },
    { r: 'ots', label: 'Órdenes de trabajo', icon: '🔧', perm: 'work_order.view' },
    { r: 'disponibilidad', label: 'Disponibilidad', icon: '▦', perm: 'kpi.view' },
    { r: 'cumplimiento', label: 'Cumplimiento inspección', icon: '☑', perm: 'work_order.view' },
    { r: 'ituran', label: 'Kilometraje Ituran', icon: '📡', perm: 'vehicle.change_status' },
    { r: 'usuarios', label: 'Usuarios', icon: '👤', perm: 'user.manage' },
    { r: 'configuracion', label: 'Configuración', icon: '⚙', perm: 'admin.settings' },
  ];

  function go(path) {
    S.route = String(path || 'inicio').replace(/^#?\/?/, '').split('/');
    try { google.script.history.push(null, null, '#/' + S.route.join('/')); } catch (e) { /* fuera de Apps Script */ }
    render();
  }
  window.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[data-go]');
    if (a) { e.preventDefault(); go(a.getAttribute('data-go')); }
  });
  function link(path, text) { return '<a href="#" data-go="' + esc(path) + '">' + text + '</a>'; }

  function shell(content) {
    var items = MENU.filter(function (m) { return !m.perm || can(m.perm); });
    app.innerHTML = '<header class="topbar"><button class="menu-btn" id="menuBtn" aria-label="Menú">☰</button><img src="' + LOGO + '" alt="OLAST">'
      + '<div class="who"><b>' + esc(S.me.fullName) + '</b> · ' + esc(S.me.roleName) + '</div>'
      + (mySites().length > 1 ? '<select id="gsite" class="site-pick" title="Sede">' + listOpts(mySites(), 'id', 'name', S.site, 'Todas las sedes') + '</select>' : '')
      + '<button class="btn secondary" id="pwBtn" title="Cambiar clave">🔑</button><button class="btn secondary" id="outBtn">Salir</button></header>'
      + '<div class="layout"><nav class="side" id="side"><div class="caption">CMMS de flota</div>'
      + items.map(function (m) { return '<a href="#" data-go="' + m.r + '" class="' + (S.route[0] === m.r || (m.r === 'flota' && S.route[0] === 'vehiculo') || (m.r === 'ots' && S.route[0] === 'ot') ? 'active' : '') + '"><span aria-hidden="true">' + m.icon + '</span>' + m.label + '</a>'; }).join('')
      + '</nav><main id="main">' + (content || '<p class="muted">Cargando…</p>') + '</main></div>';
    $('#menuBtn').onclick = function () { $('#side').classList.toggle('open'); };
    $('#outBtn').onclick = function () { call('logout').catch(function () {}); S.token = null; store.set(null); S.me = null; renderLogin(); };
    $('#pwBtn').onclick = function () { changePassword(false); };
    if ($('#gsite')) $('#gsite').onchange = function () { S.site = this.value; try { localStorage.setItem(SITE_KEY, S.site); } catch (e) { /* sin almacenamiento */ } render(); };
    return $('#main');
  }

  /** Última versión de cada pantalla: se muestra al instante (atenuada) mientras llegan los datos nuevos. */
  var SEEN = {};
  function render() {
    if (!S.me) return renderLogin();
    var r = S.route, view = VIEWS[r[0]] || VIEWS.inicio, key = r.join('/') + '|' + S.site;
    var main = shell(SEEN[key] || null);
    if (SEEN[key]) main.classList.add('stale');
    window.scrollTo(0, 0);
    Promise.resolve().then(function () { return view(main, r[1], r[2]); }).then(function () {
      main.classList.remove('stale');
      if (S.route.join('/') + '|' + S.site === key) SEEN[key] = main.innerHTML;
    }).catch(function (e) {
      main.classList.remove('stale');
      main.innerHTML = '<div class="alert danger">' + esc((e && e.message) || e) + '</div>';
    });
  }

  // ───────── Ingreso ─────────
  function renderLogin(msg) {
    app.innerHTML = '<div class="login"><form class="box stack" id="loginForm" autocomplete="on"><img src="' + LOGO + '" alt="OLAST">'
      + '<div><h1>CMMS de flota</h1><p class="muted">Ingrese con su usuario y clave.</p></div>'
      + (msg ? '<div class="alert warn">' + esc(msg) + '</div>' : '')
      + '<label class="field"><span>Usuario</span><input id="u" autocomplete="username" autocapitalize="none" required></label>'
      + '<label class="field"><span>Clave</span><input id="p" type="password" autocomplete="current-password" required></label>'
      + '<div id="err"></div><button class="btn block big" type="submit">Ingresar</button>'
      + '<p class="small muted">¿Olvidó la clave? Pídala al administrador del CMMS.</p></form></div>';
    $('#loginForm').onsubmit = function (e) {
      e.preventDefault();
      var btn = $('button', this); btn.disabled = true;
      call('login', { username: val('#u'), password: $('#p').value }).then(function (r) {
        S.token = r.token; store.set(r.token); S.me = r.user;
        return boot(r.mustChangePassword);
      }).catch(function (err) { btn.disabled = false; $('#err').innerHTML = '<div class="alert danger">' + esc(err.message) + '</div>'; });
    };
  }

  function changePassword(forced) {
    modal(forced ? 'Cree su clave personal' : 'Cambiar clave',
      (forced ? '<p class="muted">Está usando una clave temporal. Escriba una clave nueva (mínimo 4 caracteres) que pueda recordar.</p>' : '')
      + '<label class="field"><span>Clave actual</span><input id="pw0" type="password" autocomplete="current-password"></label>'
      + '<label class="field"><span>Clave nueva</span><input id="pw1" type="password" autocomplete="new-password"></label>'
      + '<label class="field"><span>Repita la clave nueva</span><input id="pw2" type="password" autocomplete="new-password"></label>',
      'Guardar clave', function (m) {
        if ($('#pw1', m).value !== $('#pw2', m).value) throw { message: 'Las claves nuevas no coinciden' };
        return call('auth.changePassword', { current: $('#pw0', m).value, next: $('#pw1', m).value }).then(function () { S.me.mustChangePassword = false; toast('Clave actualizada'); });
      });
  }

  function boot(mustChange) {
    return call('boot').then(function (r) {
      S.me = r.me; S.cat = r.catalogs;
      var start = (START || location.hash || '').replace(/^#\/?/, '');
      if (!start) start = S.me.role === 'driver' ? 'inspeccion' : 'inicio';
      go(start);
      if (mustChange || S.me.mustChangePassword) changePassword(true);
    });
  }

  // ───────── Vistas ─────────
  var VIEWS = {};

  VIEWS.inicio = function (main) {
    return call('home', { site: S.site }).then(function (h) {
      var cards = [];
      if (can('inspection.perform')) cards.push('<div class="card"><h2>Inspección pre-operacional</h2><p class="muted">Antes de salir, revise el vehículo.</p><button class="btn big block" data-go2="inspeccion" style="margin-top:12px">Iniciar inspección</button></div>');
      if (can('work_request.create')) cards.push('<div class="card"><h2>¿Encontró una falla?</h2><p class="muted">Repórtela con fotos; el taller la revisa.</p><button class="btn big block secondary" id="newReq" style="margin-top:12px">Reportar falla</button></div>');
      var stats = '';
      if (h.pm) stats += stat('Preventivos vencidos', h.pm.overdue, h.pm.overdue ? 'var(--danger)' : null, 'preventivo') + stat('Por ejecutar', h.pm.due, h.pm.due ? 'var(--warn)' : null, 'preventivo');
      if (h.pendingRequests != null) stats += stat('Avisos por revisar', h.pendingRequests, h.pendingRequests ? 'var(--warn)' : null, 'avisos');
      if (h.availability) stats += stat('Disponibilidad del mes' + (h.availability.includePreventive ? '' : ' (sin preventivos)'), pct(h.availability.value), h.availability.value != null && h.availability.value < 0.95 ? 'var(--warn)' : 'var(--ok)', 'disponibilidad');
      if (h.daily) stats += stat('Inspección de hoy', h.daily.done + ' / ' + h.daily.expected, h.daily.done < h.daily.expected ? 'var(--warn)' : 'var(--ok)', 'cumplimiento');
      var ituran = '';
      if (h.ituran !== undefined) ituran = '<div class="card"><div class="row between"><h2 style="margin:0">Kilometraje Ituran</h2>' + link('ituran', 'Ver detalle') + '</div><p class="muted">' + (h.ituran.last ? 'Último reporte leído: ' + dt(h.ituran.last) : 'Aún no se ha leído ningún reporte.') + '</p></div>';
      var notes = (h.notifications || []).map(function (n) { return '<li><b>' + esc(n.title) + '</b><p class="small muted">' + esc(n.body) + '</p><p class="small muted">' + dt(n.createdAt) + (n.link ? ' · ' + link(n.link.replace(/^#\/?/, ''), 'Abrir') : '') + '</p></li>'; }).join('');
      main.innerHTML = '<div class="stack"><div><h1>Hola, ' + esc(S.me.fullName.split(' ')[0]) + '</h1><p class="muted">' + new Date().toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' }) + '</p></div>'
        + (stats ? '<div class="grid c4">' + stats + '</div>' : '')
        + (cards.length ? '<div class="grid c2">' + cards.join('') + '</div>' : '') + ituran
        + '<div class="card"><h2>Alertas de los últimos 7 días</h2>' + (notes ? '<ul class="list">' + notes + '</ul>' : '<p class="muted">Sin alertas.</p>') + '</div></div>';
      $$('[data-go2]', main).forEach(function (b) { b.onclick = function () { go(b.dataset.go2); }; });
      if ($('#newReq')) $('#newReq').onclick = function () { newRequest(null); };
    });
    function stat(label, value, color, to) { return '<a class="card" href="#" data-go="' + to + '" style="text-decoration:none;color:inherit"><p class="small muted">' + esc(label) + '</p><p class="stat num"' + (color ? ' style="color:' + color + '"' : '') + '>' + esc(value) + '</p></a>'; }
  };

  // ── Ingreso y edición de vehículos ──
  var OWNERSHIP = { own: 'Propio', leasing: 'Leasing', rental: 'Renting', third_party: 'Tercero' };
  function vehicleForm(v, preset) {
    v = v || {}; preset = preset || {};
    var m = v.model || {}, attrs = v.attributes || {}, isNew = !v.id;
    var f = function (id, label, value, extra) { return '<label class="field"><span>' + label + '</span><input id="' + id + '" value="' + esc(value == null ? '' : value) + '"' + (extra || '') + '></label>'; };
    var body = (isNew ? '<div class="grid c2">' + f('fp', 'Placa', preset.plate || '', ' autocapitalize="characters"') + '<label class="field"><span>Sede</span><select id="fs">' + listOpts(mySites(), 'id', 'name', preset.siteId || S.site || '', 'Seleccione') + '</select></label></div>' : '<div class="grid c2">' + f('fp', 'Placa', v.plate, ' autocapitalize="characters"') + '<label class="field"><span>Sede (sucursal)</span><select id="fs">' + listOpts(S.cat.sites, 'id', 'name', v.siteId) + '</select></label></div>'
      + '<div class="grid c2" id="ftr" style="display:none"><label class="field"><span>Trasladado desde</span><input id="ftd" type="date" value="' + today() + '" max="' + today() + '"></label><label class="field"><span>Motivo del cambio de sede</span><input id="ftm" placeholder="Ej.: reasignación a la operación de la sede"></label></div>')
      + '<div class="grid c2">' + f('fmk', 'Marca', m.make || preset.make || '') + f('fmd', 'Línea', m.model || preset.model || '') + '</div>'
      + '<div class="grid c2"><label class="field"><span>Tipo</span><select id="ft">' + listOpts(S.cat.vehicleTypes, 'code', 'name', m.typeCode || preset.typeCode || 'CAR', 'Seleccione') + '</select></label>' + f('fy', 'Modelo (año)', v.year || preset.year || '', ' inputmode="numeric"') + '</div>'
      + '<div class="grid c2"><label class="field"><span>Propiedad</span><select id="fo">' + opts(OWNERSHIP, v.ownership || 'own') + '</select></label>' + f('fh', 'Titular / propietario', v.titleHolder || preset.titleHolder || '') + '</div>'
      + '<div class="grid c2">' + f('fsv', 'Servicio (público / particular)', v.serviceType) + f('fc', 'Color', v.color) + '</div>'
      + '<div class="grid c2">' + f('fv', 'VIN / chasis', v.vin) + f('fe', 'N.º motor', v.engineNumber) + '</div>'
      + '<div class="grid c2">' + f('fl', 'N.º licencia de tránsito', attrs.licenseNumber) + f('fk', 'Capacidad de carga (kg)', v.loadCapacityKg, ' inputmode="numeric"') + '</div>'
      + '<div class="grid c2">' + f('fmb', 'Mantenimiento a cargo de', attrs.maintenanceBy || (preset.maintenanceBy || 'OLAST')) + (isNew ? f('fkm', 'Kilometraje actual', preset.km || '', ' inputmode="numeric"') : can('admin.settings') ? f('fkm', 'Kilometraje actual (corrección)', v.currentOdometer, ' inputmode="numeric"') : '') + '</div>'
      + (isNew ? '<label class="field"><span>Fecha de ingreso a la flota</span><input id="fd" type="date" value="' + today() + '"></label>' : '')
      + '<label class="field"><span>Observaciones</span><textarea id="fn" rows="2">' + esc(v.notes || '') + '</textarea></label>';
    var fm = modal(isNew ? 'Ingresar vehículo a la flota' : 'Editar datos · ' + v.plate, body, isNew ? 'Ingresar' : 'Guardar', function (mm) {
      var data = {
        make: val('#fmk', mm), model: val('#fmd', mm), typeCode: val('#ft', mm), year: num('#fy', mm), ownership: val('#fo', mm), titleHolder: val('#fh', mm), serviceType: val('#fsv', mm),
        color: val('#fc', mm), vin: val('#fv', mm), engineNumber: val('#fe', mm), loadCapacityKg: num('#fk', mm), notes: val('#fn', mm),
        attributes: { licenseNumber: val('#fl', mm) || null, maintenanceBy: val('#fmb', mm) || null },
      };
      if (isNew) return call('vehicles.create', Object.assign(data, { plate: val('#fp', mm), siteId: val('#fs', mm), currentOdometer: num('#fkm', mm), startedAt: val('#fd', mm) })).then(function (r) {
        toast('Vehículo ' + r.plate + ' ingresado. Asígnele plan preventivo y criticidad.'); go('vehiculo/' + r.id);
      });
      var moved = val('#fs', mm) !== v.siteId;
      return call('vehicles.update', Object.assign(data, { id: v.id, plate: val('#fp', mm), currentOdometer: $('#fkm', mm) ? num('#fkm', mm) : null, siteId: val('#fs', mm), transferDate: moved ? val('#ftd', mm) : null, transferReason: moved ? val('#ftm', mm) : null }))
        .then(function () { toast(moved ? 'Datos actualizados · ' + v.plate + ' reasignado a ' + $('#fs', mm).selectedOptions[0].text : 'Datos actualizados'); render(); });
    });
    if (!isNew) $('#fs', fm).onchange = function () { $('#ftr', fm).style.display = this.value === v.siteId ? 'none' : ''; };
  }

  // ── Flota ──
  VIEWS.flota = function (main) {
    main.innerHTML = '<div class="stack"><div class="row between"><div><h1>Flota</h1><p class="muted" id="count"></p></div>' + (can('vehicle.edit') ? '<button class="btn" id="nv">Ingresar vehículo</button>' : '') + '</div>'
      + '<div class="row"><input id="q" placeholder="Buscar placa" style="max-width:200px">' + (mySites().length > 1 ? '<select id="fsuc" style="max-width:220px" title="Sucursal">' + listOpts(mySites(), 'id', 'name', S.site, 'Todas las sucursales') + '</select>' : '')
      + '<select id="st" style="max-width:260px">' + opts(STATUS, '', 'Estados activos') + '</select></div><div id="list"></div></div>';
    var load = function () {
      return call('vehicles.list', { q: val('#q'), site: S.site, status: val('#st') }).then(function (rows) {
        $('#count').textContent = rows.length + ' vehículo(s)' + (S.site ? ' en ' + siteLabel() : '');
        $('#list').innerHTML = rows.length ? '<div class="table-wrap"><table><thead><tr><th>Placa</th><th>Modelo</th><th>Sede</th><th>Estado</th><th>Crit.</th><th>Kilometraje</th><th>Preventivo</th><th>Alertas</th>' + (can('vehicle.edit') ? '<th></th>' : '') + '</tr></thead><tbody>'
          + rows.map(function (v) {
            return '<tr><td>' + link('vehiculo/' + v.id, '<b>' + esc(v.plate) + '</b>') + '</td><td>' + esc(v.model) + '<div class="small muted">' + esc(v.type) + '</div></td><td>' + esc(v.site) + '</td><td>' + statusBadge(v.status) + '</td>'
              + '<td>' + (v.criticality ? badge(v.criticality, v.criticality === 'A' ? 'b-danger' : v.criticality === 'B' ? 'b-warn' : '') : '<span class="muted">—</span>') + '</td>'
              + '<td class="num">' + km(v.currentOdometer) + '<div class="small muted">' + day(v.lastReadingAt) + '</div></td>'
              + '<td>' + (v.pmStatus ? badge(({ ok: 'Al día', upcoming: 'Próximo', due: 'Por ejecutar', overdue: 'Vencido' })[v.pmStatus], PM_TONE[v.pmStatus]) : '<span class="muted small">Sin plan</span>') + '</td>'
              + '<td>' + (v.docsAlert === 'expired' ? badge('Documento vencido', 'b-danger') : v.docsAlert ? badge('Documentos', 'b-warn') : '') + (v.missing ? ' ' + badge(v.missing + ' dato(s) faltante(s)', '') : '') + '</td>'
              + (can('vehicle.edit') ? '<td><button class="btn secondary" data-edv="' + esc(v.id) + '">Editar</button></td>' : '') + '</tr>';
          }).join('') + '</tbody></table></div>' : '<div class="card muted">No hay vehículos con ese filtro.</div>';
        $$('[data-edv]').forEach(function (b) {
          b.onclick = function () { call('vehicles.get', { id: b.dataset.edv }).then(function (d) { vehicleForm(Object.assign({}, d.vehicle, { model: d.model })); }, fail); };
        });
      });
    };
    if ($('#nv')) $('#nv').onclick = function () { vehicleForm(null); };
    var t; $('#q').oninput = function () { clearTimeout(t); t = setTimeout(function () { load().catch(fail); }, 300); };
    $('#st').onchange = function () { load().catch(fail); };
    if ($('#fsuc')) $('#fsuc').onchange = function () {
      S.site = this.value;
      try { localStorage.setItem(SITE_KEY, S.site); } catch (e) { /* sin almacenamiento */ }
      if ($('#gsite')) $('#gsite').value = S.site; // el selector de la barra superior queda igual
      load().catch(fail);
    };
    return load();
  };

  // ── Hoja de vida del vehículo ──
  VIEWS.vehiculo = function (main, id) {
    return call('vehicles.get', { id: id }).then(function (d) {
      var v = d.vehicle, m = d.model, attrs = v.attributes || {};
      var actions = [];
      if (can('meter.record')) actions.push('<button class="btn" id="aRead">Registrar kilometraje</button>');
      if (can('work_request.create')) actions.push('<button class="btn secondary" id="aReq">Reportar falla</button>');
      if (can('work_order.plan')) actions.push('<button class="btn secondary" id="aWo">Nueva OT</button>');
      if (can('vehicle.change_status')) actions.push('<button class="btn secondary" id="aSt">Cambiar estado</button>');
      if (can('vehicle.edit')) actions.push('<button class="btn" id="aEdit">Editar datos del vehículo</button>');
      if (can('vehicle.edit') && v.status !== 'retired') actions.push('<button class="btn secondary" id="aSite">Trasladar de sede</button>');
      if (can('vehicle.edit') && v.status === 'retired') actions.push('<button class="btn" id="aBack">Reingresar a la flota</button>');
      if (can('vehicle.edit')) actions.push('<button class="btn secondary" id="aCrit">Criticidad</button>');
      if (can('vehicle.edit')) actions.push('<button class="btn secondary" id="aDrv">Conductores</button>');
      var missing = d.missing.length ? '<div class="alert warn"><b>Datos por completar:</b> ' + d.missing.map(function (x) { return esc(x.label); }).join(', ') + '</div>' : '';
      var ficha = [
        ['Marca / línea', m ? m.make + ' ' + m.model : '—'], ['Tipo', d.type ? d.type.name : '—'], ['Modelo (año)', v.year], ['Sede', d.site], ['Color', v.color],
        ['Servicio', v.serviceType], ['VIN / chasis', v.vin], ['N.º motor', v.engineNumber], ['Propiedad', ({ own: 'Propio', leasing: 'Leasing', rental: 'Renting', third_party: 'Tercero' })[v.ownership] || v.ownership],
        ['Titular', v.titleHolder], ['Capacidad de carga', v.loadCapacityKg ? Number(v.loadCapacityKg).toLocaleString('es-CO') + ' kg' : null],
        ['Licencia de tránsito', attrs.licenseNumber], ['Mantenimiento a cargo de', attrs.maintenanceBy], ['Cilindraje', attrs.displacementCc ? attrs.displacementCc + ' cc' : null], ['Combustible', attrs.fuelType], ['Carrocería', attrs.bodyType],
        ['Criticidad', v.criticality ? v.criticality + (v.criticalityScore && v.criticalityScore.score ? ' (puntaje ' + v.criticalityScore.score + ')' : '') : null],
      ].map(function (x) { return '<div><dt>' + esc(x[0]) + '</dt><dd>' + (x[1] == null || x[1] === '' ? '<span class="muted">—</span>' : esc(x[1])) + '</dd></div>'; }).join('');
      var docs = d.documents.map(function (x) {
        var tone = x.level === 'expired' ? 'b-danger' : x.level === 'urgent' || x.level === 'missing' ? 'b-warn' : x.level === 'warning' ? 'b-brand' : 'b-ok';
        var label = x.level === 'expired' ? 'Vencido' : x.level === 'missing' ? 'Sin registrar' : x.daysLeft != null ? 'Vence en ' + x.daysLeft + ' día(s)' : 'Al día';
        return '<tr><td><b>' + esc(x.type.name) + '</b>' + (x.type.isBlocking ? '<div class="small muted">Obligatorio</div>' : '') + '</td><td>' + esc(x.doc && x.doc.number || '—') + '</td><td>' + day(x.doc && x.doc.expiresAt) + '</td><td>' + (x.doc || x.type.isBlocking ? badge(label, tone) : '') + '</td>'
          + '<td>' + (can('vehicle.edit') ? '<button class="btn secondary" data-doc="' + esc(x.type.code) + '">Editar</button>' : '') + '</td></tr>';
      }).join('');
      var pm = d.pm;
      var plans = '';
      var sched = pm.schedules.map(function (s) {
        return '<tr><td><b>' + esc(s.routine ? s.routine.code : '') + '</b> ' + esc(s.routine ? s.routine.name : '') + '<div class="small muted">' + (s.routine && s.routine.intervalDistance ? 'cada ' + km(s.routine.intervalDistance) : '') + (s.routine && s.routine.intervalDays ? ' · ' + s.routine.intervalDays + ' días' : '') + '</div></td>'
          + '<td class="num">' + km(s.lastDoneMeter) + '<div class="small muted">' + day(s.lastDoneAt) + (s.baselineEstimated ? ' · estimada' : '') + '</div></td>'
          + '<td class="num">' + km(s.nextDueMeter) + '<div class="small muted">' + day(s.nextDueDate) + '</div></td><td>' + badge(s.statusLabel + ' · ' + pct(s.pctConsumed), PM_TONE[s.status]) + (s.openWorkOrderNumber ? '<div class="small">' + link('ot/' + s.openWorkOrderId, esc(s.openWorkOrderNumber)) + '</div>' : '') + '</td>'
          + '<td>' + (can('pm_plan.manage') ? '<button class="btn secondary" data-base="' + esc(s.id) + '" data-m="' + esc(s.lastDoneMeter) + '" data-d="' + esc(String(s.lastDoneAt).slice(0, 10)) + '">Línea base</button>' : '') + '</td></tr>';
      }).join('');
      var readings = d.readings.map(function (r) {
        return '<tr><td>' + dt(r.readAt) + '</td><td class="num">' + km(r.value) + '</td><td>' + esc(SOURCE[r.source] || r.source) + '</td><td>' + (r.isFlagged ? badge('A validar', 'b-warn') + '<div class="small muted">' + esc(r.flagReason) + '</div>' : '') + '</td>'
          + '<td>' + (r.isFlagged && can('vehicle.change_status') ? '<div class="row"><button class="btn secondary" data-val="' + esc(r.id) + '">Validar</button><button class="btn secondary" data-rej="' + esc(r.id) + '" data-km="' + esc(r.value) + '">Descartar</button></div>' : '') + '</td></tr>';
      }).join('');
      var orders = d.orders.map(function (o) {
        return '<tr><td>' + link('ot/' + o.id, '<b>' + esc(o.number) + '</b>') + '</td><td>' + esc(WO_TYPE[o.type] || o.type) + '</td><td>' + badge(WO_STATUS[o.status], WO_TONE[o.status]) + '</td><td>' + esc(o.description) + '</td><td>' + day(o.date) + '</td>' + (d.totals ? '<td class="num">' + money(o.totalCost) + '</td>' : '') + '</tr>';
      }).join('');
      var insp = d.inspections.map(function (i) { return '<li>' + link('inspeccion-detalle/' + i.id, dt(i.performedAt)) + ' · ' + badge(RESULT[i.result], RESULT_TONE[i.result]) + ' · ' + km(i.odometer) + ' · ' + esc(i.signatureName) + (i.defects ? ' · ' + i.defects + ' defecto(s)' : '') + '</li>'; }).join('');
      var drivers = d.drivers.map(function (x) { return '<li><b>' + esc(x.fullName) + '</b>' + (x.isPrimary ? ' ' + badge('Principal', 'b-brand') : '') + '<div class="small muted">' + esc(x.phone || '') + (x.licenseExpiry ? ' · licencia vence ' + day(x.licenseExpiry) : '') + '</div></li>'; }).join('');
      var sitesHist = (d.sites || []).map(function (x) { return '<li><b>' + esc(x.site) + '</b> <span class="small muted">' + day(x.startedAt) + (x.endedAt ? ' → ' + day(x.endedAt) : ' · actual') + '</span>' + (x.reason ? '<div class="small">' + esc(x.reason) + '</div>' : '') + '</li>'; }).join('');
      var log = d.statusLog.map(function (x) { return '<li>' + statusBadge(x.status) + ' <span class="small muted">' + dt(x.startedAt) + (x.endedAt ? ' → ' + dt(x.endedAt) : ' · actual') + '</span><div class="small">' + esc(x.reason || '') + '</div></li>'; }).join('');
      var reqs = d.openRequests.map(function (r) { return '<li><b>' + esc(r.number) + '</b> · ' + esc(r.description) + ' <span class="small muted">' + dt(r.reportedAt) + '</span></li>'; }).join('');

      main.innerHTML = '<div class="stack"><p class="small">' + link('flota', '← Flota') + '</p>'
        + '<div class="hero"><div class="row between"><div><div class="plate">' + esc(v.plate) + '</div><p class="muted">' + esc(m ? m.make + ' ' + m.model : '') + (v.year ? ' · ' + v.year : '') + ' · ' + esc(d.site) + '</p></div>'
        + '<div style="text-align:right">' + statusBadge(v.status) + '<p class="num" style="font-size:1.3rem;font-weight:700;margin-top:6px">' + km(v.currentOdometer) + '</p><p class="small muted">' + (v.lastReadingAt ? 'leído ' + dt(v.lastReadingAt) : 'sin lecturas') + '</p></div></div>'
        + (v.statusReason ? '<p class="small" style="margin-top:6px">' + esc(v.statusReason) + '</p>' : '') + '</div>'
        + '<div class="row">' + actions.join('') + '</div>' + missing
        + (reqs ? '<div class="card"><h2>Avisos abiertos</h2><ul class="list">' + reqs + '</ul></div>' : '')
        + '<div class="card"><div class="row between" style="margin-bottom:10px"><h2 style="margin:0">Ficha técnica (licencia de tránsito)</h2>' + (can('vehicle.edit') ? '<button class="btn secondary" id="aEdit2">Editar</button>' : '') + '</div><dl class="kv">' + ficha + '</dl></div>'
        + '<div class="card"><h2>Documentos</h2><div class="table-wrap"><table><thead><tr><th>Documento</th><th>Número</th><th>Vence</th><th>Estado</th><th></th></tr></thead><tbody>' + docs + '</tbody></table></div></div>'
        + '<div class="card"><div class="row between"><h2 style="margin:0">Plan de mantenimiento preventivo</h2>' + (can('pm_plan.manage') ? '<div class="row"><select id="planSel" style="width:auto"></select><button class="btn secondary" id="planBtn">Asignar plan</button></div>' : '') + '</div>'
        + '<p class="muted" style="margin:8px 0">' + (pm.plan ? esc(pm.plan.code + ' · ' + pm.plan.name) : 'Sin plan asignado.') + '</p>'
        + (sched ? '<div class="table-wrap"><table><thead><tr><th>Rutina</th><th>Última ejecución</th><th>Próxima</th><th>Estado</th><th></th></tr></thead><tbody>' + sched + '</tbody></table></div>' : '') + '</div>'
        + '<div class="card"><h2>Órdenes de trabajo' + (d.totals ? ' <span class="small muted">· ' + d.totals.orders + ' OT · costo cerrado ' + money(d.totals.cost) + '</span>' : '') + '</h2>'
        + (orders ? '<div class="table-wrap"><table><thead><tr><th>OT</th><th>Tipo</th><th>Estado</th><th>Descripción</th><th>Fecha</th>' + (d.totals ? '<th>Costo</th>' : '') + '</tr></thead><tbody>' + orders + '</tbody></table></div>' : '<p class="muted">Sin órdenes.</p>') + '</div>'
        + '<div class="grid c2"><div class="card"><h2>Lecturas de kilometraje</h2>' + (readings ? '<div class="table-wrap"><table><thead><tr><th>Fecha</th><th>Km</th><th>Fuente</th><th></th><th></th></tr></thead><tbody>' + readings + '</tbody></table></div>' : '<p class="muted">Sin lecturas.</p>') + '</div>'
        + '<div class="card"><h2>Inspecciones recientes</h2>' + (insp ? '<ul class="list">' + insp + '</ul>' : '<p class="muted">Sin inspecciones.</p>') + '</div>'
        + '<div class="card"><h2>Conductores</h2>' + (drivers ? '<ul class="list">' + drivers + '</ul>' : '<p class="muted">Sin conductores asignados.</p>') + '</div>'
        + '<div class="card"><h2>Historial de estados</h2>' + (log ? '<ul class="list">' + log + '</ul>' : '<p class="muted">Sin cambios registrados.</p>') + '</div>'
        + '<div class="card"><h2>Historial de sedes</h2>' + (sitesHist ? '<ul class="list">' + sitesHist + '</ul>' : '<p class="muted">Siempre en ' + esc(d.site) + '.</p>') + '</div></div></div>';

      var reload = function () { return VIEWS.vehiculo(main, id); };
      var bind = function (sel, fn) { var el = $(sel, main); if (el) el.onclick = fn; };
      bind('#aRead', function () {
        modal('Registrar kilometraje · ' + v.plate, '<p class="muted">Vigente: ' + km(v.currentOdometer) + '</p><label class="field"><span>Kilometraje del tablero</span><input id="kmv" inputmode="numeric"></label>', 'Registrar', function (mm) {
          return call('vehicles.reading', { id: id, value: num('#kmv', mm) }).then(function (r) {
            toast(r.status === 'flagged' ? 'Lectura guardada como «a validar»: ' + (r.reading.flagReason || '') : 'Kilometraje registrado' + (r.pmGenerated.length ? ' · OT preventiva: ' + r.pmGenerated.join(', ') : ''), r.status === 'flagged' ? 'warn' : 'ok');
            reload();
          });
        });
      });
      bind('#aReq', function () { newRequest(v.id); });
      bind('#aEdit', function () { vehicleForm(Object.assign({}, v, { model: m })); });
      bind('#aEdit2', function () { vehicleForm(Object.assign({}, v, { model: m })); });
      bind('#aSite', function () {
        modal('Trasladar ' + v.plate + ' de sede', '<p class="muted">Sede actual: <b>' + esc(d.site) + '</b>. Desde la fecha del traslado, el vehículo cuenta en la nueva sede (disponibilidad, OT y avisos).</p>'
          + '<label class="field"><span>Nueva sede</span><select id="ts">' + listOpts(S.cat.sites.filter(function (x) { return x.id !== v.siteId; }), 'id', 'name', '', 'Seleccione') + '</select></label>'
          + '<label class="field"><span>Desde</span><input id="td" type="date" value="' + today() + '" max="' + today() + '"></label>'
          + '<label class="field"><span>Motivo</span><input id="tr" placeholder="Ej.: refuerzo de la operación en la sede"></label>', 'Trasladar', function (mm) {
          return call('vehicles.transfer', { id: id, siteId: val('#ts', mm), date: val('#td', mm), reason: val('#tr', mm) }).then(function (r) { toast(v.plate + ' ahora está en ' + r.site); reload(); });
        });
      });
      bind('#aBack', function () {
        modal('Reingresar ' + v.plate, '<label class="field"><span>Sede</span><select id="bs">' + listOpts(S.cat.sites, 'id', 'name', v.siteId) + '</select></label>'
          + '<label class="field"><span>Kilometraje actual</span><input id="bk" inputmode="numeric" value="' + esc(v.currentOdometer || '') + '"></label>'
          + '<label class="field"><span>Motivo</span><input id="br" placeholder="Ej.: regresa del taller / nuevo contrato"></label>', 'Reingresar', function (mm) {
          return call('vehicles.reactivate', { id: id, siteId: val('#bs', mm), currentOdometer: num('#bk', mm), reason: val('#br', mm) }).then(function () { toast(v.plate + ' reingresó a la flota'); reload(); });
        });
      });
      bind('#aWo', function () { newOrder(v.id); });
      bind('#aSt', function () {
        modal('Cambiar estado · ' + v.plate, '<label class="field"><span>Nuevo estado</span><select id="ns">' + opts(STATUS, v.status) + '</select></label><label class="field"><span>Motivo</span><textarea id="nr" rows="3"></textarea></label>', 'Cambiar', function (mm) {
          return call('vehicles.status', { id: id, status: val('#ns', mm), reason: val('#nr', mm) }).then(function () { toast('Estado actualizado'); reload(); });
        });
      });
      bind('#aCrit', function () {
        var c = v.criticalityScore || {};
        var q = function (k, label, hint) { return '<label class="field"><span>' + label + '</span><select id="c_' + k + '">' + opts({ 1: '1 · Bajo', 2: '2 · Medio', 3: '3 · Alto' }, String(c[k] || 2)) + '</select><span class="small muted">' + hint + '</span></label>'; };
        modal('Criticidad · ' + v.plate, q('operationalImpact', 'Impacto en la operación', '¿Cuánto afecta la operación si el vehículo para?') + q('safety', 'Seguridad', 'Riesgo para personas y cumplimiento legal') + q('repairCost', 'Costo de reparación', 'Costo típico de sus fallas') + q('usage', 'Uso', 'Intensidad de uso (km / horas)'), 'Calcular y guardar', function (mm) {
          var crit = {}; ['operationalImpact', 'safety', 'repairCost', 'usage'].forEach(function (k) { crit[k] = Number(val('#c_' + k, mm)); });
          return call('vehicles.criticality', { id: id, criteria: crit }).then(function (r) { toast('Criticidad ' + r.category + ' (puntaje ' + r.score + ')'); reload(); });
        });
      });
      bind('#aDrv', function () {
        var current = d.drivers.map(function (x) { return x.id; });
        var primary = (d.drivers.filter(function (x) { return x.isPrimary; })[0] || {}).id;
        var list = (S.cat.drivers || []).map(function (x) { return '<label class="row" style="gap:10px"><input type="checkbox" value="' + esc(x.id) + '" style="width:20px;height:20px"' + (current.indexOf(x.id) >= 0 ? ' checked' : '') + '><span style="flex:1">' + esc(x.fullName) + '</span><input type="radio" name="prim" value="' + esc(x.id) + '" style="width:20px;height:20px"' + (x.id === primary ? ' checked' : '') + ' title="Principal"></label>'; }).join('');
        modal('Conductores · ' + v.plate, list ? '<p class="small muted">Marque los conductores; el círculo indica el principal.</p>' + list : '<p class="muted">No hay conductores registrados.</p>', 'Guardar', function (mm) {
          var ids = $$('input[type=checkbox]:checked', mm).map(function (x) { return x.value; });
          var p = $('input[name=prim]:checked', mm);
          return call('vehicles.drivers', { id: id, driverIds: ids, primaryId: p && ids.indexOf(p.value) >= 0 ? p.value : null }).then(function () { toast('Conductores actualizados'); reload(); });
        });
      });
      $$('[data-doc]', main).forEach(function (b) {
        b.onclick = function () {
          var x = d.documents.filter(function (y) { return y.type.code === b.dataset.doc; })[0], doc = x.doc || {};
          modal(x.type.name + ' · ' + v.plate, '<label class="field"><span>Número</span><input id="dn" value="' + esc(doc.number || '') + '"></label><label class="field"><span>Entidad que lo expide</span><input id="di" value="' + esc(doc.issuer || '') + '"></label>'
            + '<div class="grid c2"><label class="field"><span>Expedición</span><input id="dd1" type="date" value="' + esc((doc.issuedAt || '').slice(0, 10)) + '"></label><label class="field"><span>Vencimiento</span><input id="dd2" type="date" value="' + esc((doc.expiresAt || '').slice(0, 10)) + '"></label></div>', 'Guardar', function (mm) {
            return call('vehicles.document', { id: id, typeCode: x.type.code, doc: { number: val('#dn', mm), issuer: val('#di', mm), issuedAt: val('#dd1', mm), expiresAt: val('#dd2', mm) } }).then(function (r) {
              toast(r.vehicleStatusChange ? 'Documento guardado · estado: ' + STATUS[r.vehicleStatusChange] : 'Documento guardado'); reload();
            });
          });
        };
      });
      $$('[data-val]', main).forEach(function (b) {
        b.onclick = function () { if (confirm('¿Confirma que esta lectura es correcta? Pasará a ser el kilometraje vigente.')) call('vehicles.validateReading', { id: id, readingId: b.dataset.val }).then(function () { toast('Lectura validada'); reload(); }, fail); };
      });
      $$('[data-rej]', main).forEach(function (b) {
        b.onclick = function () {
          modal('Descartar lectura de ' + km(b.dataset.km), '<p>La lectura se elimina y no afecta el kilometraje ni el preventivo.</p><label class="field"><span>Motivo</span><input id="rjr" placeholder="Ej.: error del reporte de Ituran, corregido"></label>', 'Descartar', function (mm) {
            return call('vehicles.rejectReading', { id: id, readingId: b.dataset.rej, reason: val('#rjr', mm) }).then(function () { toast('Lectura descartada'); reload(); });
          }, true);
        };
      });
      $$('[data-base]', main).forEach(function (b) {
        b.onclick = function () {
          modal('Última ejecución conocida', '<p class="muted">Corrija cuándo y con qué kilometraje se hizo esta rutina por última vez. El sistema recalcula la próxima.</p><div class="grid c2"><label class="field"><span>Fecha</span><input id="bd" type="date" value="' + esc(b.dataset.d) + '"></label><label class="field"><span>Kilometraje</span><input id="bm" inputmode="numeric" value="' + esc(b.dataset.m) + '"></label></div>', 'Guardar', function (mm) {
            return call('pm.baseline', { scheduleId: b.dataset.base, lastDoneAt: val('#bd', mm), lastDoneMeter: num('#bm', mm) }).then(function (r) { toast('Línea base guardada' + (r.generated && r.generated.length ? ' · OT: ' + r.generated.join(', ') : '')); reload(); });
          });
        };
      });
      if ($('#planSel', main)) call('pm.plans').then(function (ps) {
        $('#planSel', main).innerHTML = listOpts(ps, 'id', function (p) { return p.code + ' · ' + p.name; }, v.maintenancePlanId || '', 'Sin plan');
        $('#planBtn', main).onclick = function () {
          var pid = val('#planSel', main) || null;
          if (!confirm(pid ? '¿Asignar este plan? Las rutinas se recalculan desde el último preventivo cerrado (o el kilometraje actual).' : '¿Quitar el plan del vehículo?')) return;
          call('pm.assignPlan', { id: id, planId: pid }).then(function (r) { toast('Plan actualizado' + (r.generated && r.generated.length ? ' · OT: ' + r.generated.join(', ') : '')); reload(); }, fail);
        };
      });
      return plans;
    });
  };

  VIEWS.vehiculos = function (main, id) { return id ? VIEWS.vehiculo(main, id) : VIEWS.flota(main); }; // enlaces de las alertas

  // ── Preventivo ──
  VIEWS.preventivo = function (main) {
    main.innerHTML = '<div class="stack"><div class="row between"><div><h1>Preventivo</h1><p class="muted">Rutinas por vehículo, las más urgentes primero.</p></div>'
      + (can('pm_plan.manage') ? '<button class="btn secondary" id="recalc">Recalcular ahora</button>' : '') + '</div>'
      + '<div class="tabs" id="tabs"><button data-s="overdue,due" class="on">Vencidos y por ejecutar</button><button data-s="upcoming">Próximos</button><button data-s="">Todos</button></div><div id="list"></div></div>';
    var load = function (st) {
      return call('pm.forecast', { statuses: st ? st.split(',') : [], site: S.site }).then(function (rows) {
        $('#list').innerHTML = rows.length ? '<div class="table-wrap"><table><thead><tr><th>Placa</th><th>Rutina</th><th>Estado</th><th>Km actual</th><th>Próxima</th><th>Faltan</th><th>OT</th></tr></thead><tbody>'
          + rows.map(function (r) {
            return '<tr><td>' + link('vehiculo/' + r.vehicleId, '<b>' + esc(r.plate) + '</b>') + '</td><td>' + esc(r.routine) + (r.baselineEstimated ? '<div class="small muted">línea base estimada</div>' : '') + '</td><td>' + badge(r.statusLabel + ' · ' + pct(r.pctConsumed), PM_TONE[r.status]) + '</td>'
              + '<td class="num">' + km(r.currentOdometer) + '</td><td class="num">' + km(r.nextDueMeter) + '<div class="small muted">' + day(r.nextDueDate) + (r.projectedDueDate ? ' · proyectado ' + day(r.projectedDueDate) : '') + '</div></td>'
              + '<td class="num"' + (r.kmLeft != null && r.kmLeft < 0 ? ' style="color:var(--danger);font-weight:600"' : '') + '>' + km(r.kmLeft) + '</td><td>' + (r.openWorkOrderId ? link('ot/' + r.openWorkOrderId, esc(r.openWorkOrderNumber)) : '—') + '</td></tr>';
          }).join('') + '</tbody></table></div>' : '<div class="card muted">Nada en esta vista.</div>';
      });
    };
    $$('#tabs button').forEach(function (b) { b.onclick = function () { $$('#tabs button').forEach(function (x) { x.classList.toggle('on', x === b); }); load(b.dataset.s).catch(fail); }; });
    if ($('#recalc')) $('#recalc').onclick = function () { call('pm.recompute').then(function (r) { toast('Recalculado: ' + r.vehicles + ' vehículo(s)' + (r.generated && r.generated.length ? ' · OT nuevas: ' + r.generated.length : '')); load('overdue,due'); }, fail); };
    return load('overdue,due');
  };

  // ── Avisos de falla ──
  function newRequest(vehicleId) {
    var pick = function (vs) {
      var body = (vehicleId ? '' : '<label class="field"><span>Vehículo</span><select id="rv">' + listOpts(vs, 'id', function (v) { return v.plate + ' · ' + v.model; }, '', 'Seleccione') + '</select></label>')
        + '<label class="field"><span>¿Qué falla encontró?</span><textarea id="rd" rows="3" placeholder="Ej.: ruido en el freno delantero al frenar"></textarea></label>'
        + '<label class="field"><span>¿El vehículo puede operar?</span><select id="ro">' + opts(CAN_OPERATE, 'yes') + '</select></label>'
        + (can('work_request.review') ? '<label class="field"><span>Consecuencia</span><select id="rc">' + opts(CONSEQUENCE, '', 'Sin clasificar') + '</select></label>' : '')
        + '<label class="field"><span>Kilometraje (opcional)</span><input id="rk" inputmode="numeric"></label><div id="rph"></div>';
      var m = modal('Reportar falla', body, 'Enviar aviso', function (mm) {
        return call('requests.create', { vehicleId: vehicleId || val('#rv', mm), description: val('#rd', mm), canOperate: val('#ro', mm), consequence: val('#rc', mm) || null, odometer: num('#rk', mm), photos: ph.list.map(function (p) { return { name: p.name, mimeType: p.mimeType, base64: p.base64 }; }) })
          .then(function (r) { toast('Aviso ' + r.number + ' enviado' + (r.vehicleStatus ? ' · vehículo: ' + STATUS[r.vehicleStatus] : '') + (r.readingNote ? ' · ' + r.readingNote : '')); if (S.route[0] === 'avisos' || S.route[0] === 'vehiculo') render(); });
      });
      var ph = photoField(m, '#rph');
    };
    if (vehicleId) return pick([]);
    (can('vehicle.view') ? call('vehicles.list', {}) : call('inspections.mine').then(function (vs) { return vs; })).then(pick, fail);
  }

  VIEWS.avisos = function (main) {
    var reviewer = can('work_request.review');
    main.innerHTML = '<div class="stack"><div class="row between"><div><h1>Avisos de falla</h1><p class="muted">' + (reviewer ? 'Revise cada aviso: apruébelo (crea la OT), agrúpelo a una OT abierta o recházelo.' : 'Sus avisos y su estado.') + '</p></div><button class="btn" id="nr">Reportar falla</button></div>'
      + '<div class="tabs" id="tabs"><button data-s="pending" class="on">Por revisar</button><button data-s="approved">Aprobados</button><button data-s="rejected">Rechazados</button><button data-s="">Todos</button></div><div id="list"></div></div>';
    $('#nr').onclick = function () { newRequest(null); };
    var load = function (st) {
      return call('requests.list', { status: st, site: S.site }).then(function (rows) {
        $('#list').innerHTML = rows.length ? rows.map(function (r) {
          return '<div class="card" style="margin-bottom:12px"><div class="row between"><div><b>' + esc(r.number) + '</b> · ' + link('vehiculo/' + r.vehicleId, esc(r.plate)) + ' <span class="small muted">' + esc(r.site) + ' · ' + dt(r.reportedAt) + '</span></div>'
            + '<div class="row">' + badge(REQ_STATUS[r.status], r.status === 'rejected' ? '' : r.status === 'approved' || r.status === 'merged' ? 'b-ok' : 'b-warn') + badge(CAN_OPERATE[r.canOperate], r.canOperate === 'no' ? 'b-danger' : r.canOperate === 'restricted' ? 'b-warn' : '') + (r.priority ? badge(PRIORITY[r.priority] || r.priority, PRIORITY_TONE[r.priority]) : '') + '</div></div>'
            + '<p style="margin-top:8px">' + esc(r.description) + '</p>'
            + (r.rejectionReason ? '<p class="small muted">Motivo del rechazo: ' + esc(r.rejectionReason) + '</p>' : '')
            + (r.workOrderId ? '<p class="small">OT: ' + link('ot/' + r.workOrderId, esc(r.workOrderNumber)) + '</p>' : '')
            + (r.photos && r.photos.length ? '<div data-ph="' + esc(r.photos.join(',')) + '" style="margin-top:8px"><button class="btn secondary" data-showph>Ver ' + r.photos.length + ' foto(s)</button></div>' : '')
            + (reviewer && (r.status === 'new' || r.status === 'in_review') ? '<div class="row" style="margin-top:10px"><button class="btn" data-ap="' + esc(r.id) + '">Aprobar / crear OT</button><button class="btn secondary" data-rj="' + esc(r.id) + '">Rechazar</button></div>' : '') + '</div>';
        }).join('') : '<div class="card muted">No hay avisos en esta vista.</div>';
        $$('[data-showph]').forEach(function (b) { b.onclick = function () { var box = b.parentNode; showPhotos(box.dataset.ph.split(','), box); }; });
        $$('[data-ap]').forEach(function (b) {
          b.onclick = function () {
            var r = rows.filter(function (x) { return x.id === b.dataset.ap; })[0];
            call('orders.list', { status: 'open', vehicleId: r.vehicleId }).then(function (open) {
              modal('Aprobar aviso ' + r.number, '<label class="field"><span>Tipo de OT</span><select id="at">' + opts({ CP: WO_TYPE.CP, CE: WO_TYPE.CE, AUX: WO_TYPE.AUX, SIN: WO_TYPE.SIN }, r.canOperate === 'no' ? 'CE' : 'CP') + '</select></label>'
                + '<label class="field"><span>Prioridad</span><select id="ap">' + opts(PRIORITY, r.priority || 'P3') + '</select></label>'
                + (open.length ? '<label class="field"><span>O agrupar en una OT abierta del vehículo</span><select id="am">' + listOpts(open, 'id', function (o) { return o.number + ' · ' + (WO_TYPE[o.type] || o.type) + ' · ' + WO_STATUS[o.status]; }, '', 'No, crear OT nueva') + '</select></label>' : ''), 'Aprobar', function (mm) {
                return call('requests.review', { id: r.id, action: 'approve', type: val('#at', mm), priority: val('#ap', mm), mergeInto: val('#am', mm) || null }).then(function (x) { toast((x.status === 'merged' ? 'Agrupado en ' : 'OT creada: ') + x.number); load(st); });
              });
            }, fail);
          };
        });
        $$('[data-rj]').forEach(function (b) {
          b.onclick = function () {
            modal('Rechazar aviso', '<label class="field"><span>Motivo (se informa a quien reportó)</span><textarea id="rr" rows="3"></textarea></label>', 'Rechazar', function (mm) {
              return call('requests.review', { id: b.dataset.rj, action: 'reject', reason: val('#rr', mm) }).then(function () { toast('Aviso rechazado'); load(st); });
            }, true);
          };
        });
      });
    };
    $$('#tabs button').forEach(function (b) { b.onclick = function () { $$('#tabs button').forEach(function (x) { x.classList.toggle('on', x === b); }); load(b.dataset.s).catch(fail); }; });
    return load('pending');
  };

  // ── Órdenes de trabajo ──
  function newOrder(vehicleId) {
    var go2 = function (vs) {
      modal('Nueva orden de trabajo', (vehicleId ? '' : '<label class="field"><span>Vehículo</span><select id="ov">' + listOpts(vs, 'id', 'plate', '', 'Seleccione') + '</select></label>')
        + '<div class="grid c2"><label class="field"><span>Tipo</span><select id="ot">' + opts(WO_TYPE, 'CP') + '</select></label><label class="field"><span>Prioridad</span><select id="op">' + opts(PRIORITY, 'P3') + '</select></label></div>'
        + '<label class="field"><span>Trabajo a realizar</span><textarea id="od" rows="3"></textarea></label>', 'Crear OT', function (mm) {
        return call('orders.create', { vehicleId: vehicleId || val('#ov', mm), type: val('#ot', mm), priority: val('#op', mm), description: val('#od', mm) }).then(function (r) { toast('OT ' + r.number + ' creada'); go('ot/' + r.id); });
      });
    };
    if (vehicleId) return go2([]);
    call('vehicles.list', {}).then(go2, fail);
  }

  VIEWS.ots = function (main) {
    main.innerHTML = '<div class="stack"><div class="row between"><h1>Órdenes de trabajo</h1>' + (can('work_order.plan') ? '<button class="btn" id="nw">Nueva OT</button>' : '') + '</div>'
      + '<div class="tabs" id="tabs"><button data-s="open" class="on">Abiertas</button><button data-s="closed">Cerradas</button><button data-s="all">Todas</button></div><div id="list"></div></div>';
    if ($('#nw')) $('#nw').onclick = function () { newOrder(null); };
    var load = function (st) {
      return call('orders.list', { status: st, site: S.site }).then(function (rows) {
        var cost = rows.length && rows[0].totalCost !== null;
        $('#list').innerHTML = rows.length ? '<div class="table-wrap"><table><thead><tr><th>OT</th><th>Placa</th><th>Tipo</th><th>Prioridad</th><th>Estado</th><th>Descripción</th><th>' + (st === 'closed' ? 'Cerrada' : 'Creada') + '</th>' + (cost ? '<th>Costo</th>' : '') + '</tr></thead><tbody>'
          + rows.map(function (o) {
            return '<tr><td>' + link('ot/' + o.id, '<b>' + esc(o.number) + '</b>') + '</td><td>' + link('vehiculo/' + o.vehicleId, esc(o.plate)) + '</td><td>' + esc(WO_TYPE[o.type] || o.type) + '</td><td>' + badge(o.priority, PRIORITY_TONE[o.priority]) + '</td><td>' + badge(WO_STATUS[o.status], WO_TONE[o.status]) + '</td>'
              + '<td>' + esc(o.description.length > 90 ? o.description.slice(0, 90) + '…' : o.description) + '</td><td>' + day(st === 'closed' ? o.closedAt : o.createdAt) + '</td>' + (cost ? '<td class="num">' + money(o.totalCost) + '</td>' : '') + '</tr>';
          }).join('') + '</tbody></table></div>' : '<div class="card muted">No hay órdenes en esta vista.</div>';
      });
    };
    $$('#tabs button').forEach(function (b) { b.onclick = function () { $$('#tabs button').forEach(function (x) { x.classList.toggle('on', x === b); }); load(b.dataset.s).catch(fail); }; });
    return load('open');
  };

  VIEWS.ot = function (main, id) {
    return call('orders.get', { id: id }).then(function (d) {
      var o = d.order, canCost = o.totalCost !== null;
      var tasks = (o.tasks || []).map(function (t, i) { return '<li class="row" style="gap:10px"><input type="checkbox" data-task="' + i + '" style="width:20px;height:20px"' + (t.done ? ' checked' : '') + (o.status === 'in_progress' ? '' : ' disabled') + '><span>' + esc(t.description) + '</span></li>'; }).join('');
      var failures = (o.failures || []).map(function (f) { return '<li>' + esc(name(S.cat.components, f.componentCode)) + ' · ' + esc(name(S.cat.failureModes, f.failureMode)) + ' · ' + esc(name(S.cat.failureCauses, f.cause)) + ' · ' + esc(name(S.cat.repairActions, f.action)) + '</li>'; }).join('');
      var events = d.events.map(function (e) { return '<li><b>' + esc(ACTION[e.action] || e.action) + '</b>' + (e.toStatus ? ' → ' + esc(WO_STATUS[e.toStatus] || e.toStatus) : '') + ' <span class="small muted">' + dt(e.at) + '</span>' + (e.comment ? '<div class="small">' + esc(HOLD[e.comment] || e.comment) + '</div>' : '') + '</li>'; }).join('');
      var reqs = d.requests.map(function (r) { return '<li><b>' + esc(r.number) + '</b> · ' + esc(r.description) + (r.photos && r.photos.length ? '<div data-ph="' + esc(r.photos.join(',')) + '"><button class="btn secondary" data-showph>Ver ' + r.photos.length + ' foto(s)</button></div>' : '') + '</li>'; }).join('');
      var permFor = function (a) { return a === 'close' ? 'work_order.close' : a === 'schedule' || a === 'cancel' ? 'work_order.plan' : 'work_order.execute'; };
      var acts = d.actions.filter(function (a) { return can(permFor(a)); }).map(function (a) { return '<button class="btn' + (a === 'cancel' || a === 'reject_verification' ? ' secondary' : '') + '" data-act="' + a + '">' + esc(ACTION[a] || a) + '</button>'; }).join('');
      main.innerHTML = '<div class="stack"><p class="small">' + link('ots', '← Órdenes de trabajo') + '</p>'
        + '<div class="hero"><div class="row between"><div><div class="plate">' + esc(o.number) + '</div><p class="muted">' + link('vehiculo/' + o.vehicleId, esc(d.plate)) + ' · ' + esc(d.site) + ' · ' + esc(WO_TYPE[o.type] || o.type) + '</p></div>'
        + '<div class="row">' + badge(PRIORITY[o.priority] || o.priority, PRIORITY_TONE[o.priority]) + badge(WO_STATUS[o.status], WO_TONE[o.status]) + (o.isRework ? badge('Retrabajo', 'b-danger') : '') + '</div></div>'
        + '<p style="margin-top:8px">' + esc(o.description) + '</p></div>'
        + (acts ? '<div class="row">' + acts + '</div>' : '')
        + (o.status === 'completed' ? '<div class="alert warn">Trabajo terminado: falta la verificación de quien recibe el vehículo para cerrar la OT.</div>' : '')
        + '<div class="grid c2"><div class="card"><h2>Datos</h2><dl class="kv">'
        + kv('Km de ingreso', km(o.odometerIn)) + kv('Programada', day(o.plannedStart)) + kv('Inicio', dt(o.actualStart)) + kv('Fin', dt(o.actualEnd)) + kv('Cierre', dt(o.closedAt)) + kv('Estado del vehículo', STATUS[d.vehicleStatus])
        + (canCost ? kv('Mano de obra', money(o.laborCost)) + kv('Repuestos', money(o.partsCost)) + kv('Servicios externos', money(o.externalCost)) + kv('Total', money(o.totalCost)) : '')
        + kv('Proveedor', o.supplier || '—') + kv('Factura', o.invoice || '—') + '</dl>' + (o.completionNotes ? '<p style="margin-top:10px"><b>Notas:</b> ' + esc(o.completionNotes) + '</p>' : '') + (o.cancelReason ? '<p class="muted">Cancelada: ' + esc(o.cancelReason) + '</p>' : '') + '</div>'
        + '<div class="card"><h2>Tareas</h2>' + (tasks ? '<ul class="list">' + tasks + '</ul>' : '<p class="muted">Sin lista de tareas.</p>') + (d.requiresCoding ? '<h2 style="margin-top:16px">Codificación de la falla</h2>' + (failures ? '<ul class="list">' + failures + '</ul>' : '<p class="muted">Se registra al terminar el trabajo.</p>') : '') + '</div>'
        + (reqs ? '<div class="card"><h2>Avisos que originaron la OT</h2><ul class="list">' + reqs + '</ul></div>' : '')
        + '<div class="card"><h2>Bitácora</h2><ul class="list">' + events + '</ul></div></div></div>';
      $$('[data-showph]', main).forEach(function (b) { b.onclick = function () { var box = b.parentNode; showPhotos(box.dataset.ph.split(','), box); }; });
      $$('[data-act]', main).forEach(function (b) { b.onclick = function () { woAction(d, b.dataset.act); }; });
    });
    function kv(k, v) { return '<div><dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd></div>'; }
    function name(list, code) { if (!code) return '—'; var x = (list || []).filter(function (y) { return y.code === code; })[0]; return x ? code + ' ' + x.name : code; }
  };

  function woAction(d, action) {
    var o = d.order, reload = function () { VIEWS.ot($('#main'), o.id); };
    var send = function (args) { return call('orders.action', Object.assign({ id: o.id, action: action }, args)).then(function (r) { toast('OT ' + (WO_STATUS[r.status] || r.status) + (r.isRework ? ' · marcada como RETRABAJO' : '')); reload(); }); };
    var codeOpts = function (list, sel, empty) { return listOpts(list, 'code', function (x) { return x.code + ' · ' + x.name; }, sel, empty); };
    if (action === 'schedule') return modal('Programar OT', '<label class="field"><span>Fecha y hora</span><input id="ps" type="datetime-local"></label>', 'Programar', function (m) { return send({ plannedStart: val('#ps', m) || null }); });
    if (action === 'start') return modal('Iniciar trabajo', '<label class="field"><span>Kilometraje de ingreso</span><input id="ki" inputmode="numeric" value="' + esc(o.odometerIn || d.currentOdometer || '') + '"></label>', 'Iniciar', function (m) { return send({ odometerIn: num('#ki', m) }); });
    if (action === 'hold') return modal('Poner en espera', '<label class="field"><span>Motivo</span><select id="hr">' + opts(HOLD, 'REPUESTO') + '</select></label><p class="small muted">Si espera repuesto, el vehículo pasa a «espera repuesto».</p>', 'Poner en espera', function (m) { return send({ holdReason: val('#hr', m) }); });
    if (action === 'cancel') return modal('Cancelar OT', '<label class="field"><span>Motivo</span><textarea id="cr" rows="3"></textarea></label>', 'Cancelar OT', function (m) { return send({ cancelReason: val('#cr', m) }); }, true);
    if (action === 'reject_verification') return modal('Rechazar verificación', '<label class="field"><span>¿Qué quedó pendiente?</span><textarea id="rv" rows="3"></textarea></label>', 'Devolver a ejecución', function (m) { return send({ comment: val('#rv', m) }); }, true);
    if (action === 'close') return modal('Verificar y cerrar', '<p>Confirme que el trabajo quedó bien hecho y el vehículo puede volver a operar.</p><label class="field"><span>Comentario (opcional)</span><input id="cc"></label>', 'Cerrar OT', function (m) { return send({ comment: val('#cc', m) || null }); });
    if (action === 'complete') {
      var f = (o.failures && o.failures[0]) || {};
      var tasks = (o.tasks || []).map(function (t, i) { return '<label class="row" style="gap:10px"><input type="checkbox" data-t="' + i + '" style="width:20px;height:20px"' + (t.done ? ' checked' : '') + '><span>' + esc(t.description) + '</span></label>'; }).join('');
      var body = (tasks ? '<div><p class="small" style="font-weight:600;margin-bottom:6px">Tareas realizadas</p>' + tasks + '</div>' : '')
        + (d.requiresCoding ? '<div class="stack"><p class="small" style="font-weight:600">Codificación de la falla (obligatoria en correctivos)</p>'
          + '<label class="field"><span>Componente</span><select id="fc">' + codeOpts(S.cat.components, f.componentCode, 'Seleccione') + '</select></label>'
          + '<label class="field"><span>Modo de falla</span><select id="fm">' + codeOpts(S.cat.failureModes, f.failureMode, 'Seleccione') + '</select></label>'
          + '<label class="field"><span>Causa</span><select id="fa">' + codeOpts(S.cat.failureCauses, f.cause, 'Seleccione') + '</select></label>'
          + '<label class="field"><span>Acción</span><select id="fx">' + codeOpts(S.cat.repairActions, f.action, 'Seleccione') + '</select></label></div>' : '')
        + (o.totalCost !== null ? '<div class="grid c2"><label class="field"><span>Mano de obra $</span><input id="c1" inputmode="numeric" value="' + esc(o.laborCost || '') + '"></label><label class="field"><span>Repuestos $</span><input id="c2" inputmode="numeric" value="' + esc(o.partsCost || '') + '"></label>'
          + '<label class="field"><span>Servicios externos $</span><input id="c3" inputmode="numeric" value="' + esc(o.externalCost || '') + '"></label><label class="field"><span>Proveedor / taller</span><input id="sp" value="' + esc(o.supplier || '') + '"></label>'
          + '<label class="field"><span>Factura</span><input id="iv" value="' + esc(o.invoice || '') + '"></label></div>' : '')
        + '<label class="field"><span>Notas del trabajo</span><textarea id="nt" rows="3">' + esc(o.completionNotes || '') + '</textarea></label>';
      return modal('Terminar trabajo', body, 'Terminar', function (m) {
        var args = { tasks: (o.tasks || []).map(function (t, i) { return { description: t.description, done: $('[data-t="' + i + '"]', m).checked }; }), completionNotes: val('#nt', m) };
        if (d.requiresCoding) args.failures = [{ componentCode: val('#fc', m), failureMode: val('#fm', m) || null, cause: val('#fa', m) || null, action: val('#fx', m) || null }];
        if (o.totalCost !== null) Object.assign(args, { laborCost: num('#c1', m) || 0, partsCost: num('#c2', m) || 0, externalCost: num('#c3', m) || 0, supplier: val('#sp', m), invoice: val('#iv', m) });
        return send(args);
      });
    }
    return send({});
  }

  // ── Inspección pre-operacional ──
  VIEWS.inspeccion = function (main, vehicleId) {
    if (vehicleId) return inspectionForm(main, vehicleId);
    return call('inspections.mine').then(function (vs) {
      main.innerHTML = '<div class="stack"><div><h1>Inspección pre-operacional</h1><p class="muted">Elija el vehículo que va a conducir.</p></div>'
        + (vs.length ? '<div class="grid c2">' + vs.map(function (v) {
          return '<a class="card" href="#" data-go="inspeccion/' + v.id + '" style="text-decoration:none;color:inherit"><div class="row between"><div class="plate" style="font-size:1.4rem">' + esc(v.plate) + '</div>' + (v.today ? badge('Hoy: ' + RESULT[v.today.result], RESULT_TONE[v.today.result]) : badge('Pendiente hoy', 'b-warn')) + '</div>'
            + '<p class="muted">' + esc(v.model) + ' · ' + esc(v.site) + '</p><p class="small">' + km(v.currentOdometer) + (v.status !== 'operational' ? ' · ' + esc(STATUS[v.status]) : '') + '</p></a>';
        }).join('') + '</div>' : '<div class="card muted">No tiene vehículos asignados. Pida al jefe de mantenimiento que lo asigne como conductor.</div>') + '</div>';
    });
  };

  function inspectionForm(main, vehicleId) {
    var started = Date.now();
    return call('inspections.start', { vehicleId: vehicleId }).then(function (d) {
      var v = d.vehicle, ans = {}, photos = {};
      var known = {}; d.openDefects.forEach(function (x) { known[x.itemId] = x; });
      main.innerHTML = '<div class="stack" style="max-width:640px"><p class="small">' + link('inspeccion', '← Vehículos') + '</p>'
        + '<div class="hero"><div class="plate">' + esc(v.plate) + '</div><p class="muted">' + esc(v.model) + ' · km vigente ' + km(v.currentOdometer) + '</p></div>'
        + '<label class="field"><span>Kilometraje del tablero</span><input id="ik" inputmode="numeric" placeholder="' + esc(v.currentOdometer || '') + '" style="font-size:1.3rem;height:54px"></label>'
        + d.items.map(function (it, n) {
          var k = known[it.id];
          return '<div class="item" data-item="' + esc(it.id) + '"><p><b>' + (n + 1) + '.</b> ' + esc(it.text) + (it.isCritical ? ' ' + badge('Crítico', 'b-danger') : '') + '</p>'
            + (k ? '<p class="small" style="color:var(--warn)">Ya reportado: aviso ' + esc(k.request.number) + (k.request.workOrderNumber ? ' · OT ' + esc(k.request.workOrderNumber) : '') + '</p>' : '')
            + '<div class="answers"><button data-a="ok">Bien</button><button data-a="defect">Falla</button><button data-a="na">No aplica</button></div>'
            + '<div class="stack" data-extra style="display:none;margin-top:10px"><input data-c placeholder="Describa la falla"' + (k && k.comment ? ' value="' + esc(k.comment) + '"' : '') + '><div data-ph></div></div></div>';
        }).join('')
        + '<label class="field"><span>Nombre de quien inspecciona (firma)</span><input id="isg" value="' + esc(S.me.fullName) + '"></label>'
        + '<div id="ierr"></div><button class="btn big block" id="isend">Enviar inspección</button></div>';
      $$('[data-item]', main).forEach(function (box) {
        var itemId = box.dataset.item;
        $$('[data-a]', box).forEach(function (b) {
          b.onclick = function () {
            ans[itemId] = b.dataset.a;
            $$('[data-a]', box).forEach(function (x) { x.className = x === b ? 'on-' + x.dataset.a : ''; });
            box.classList.toggle('defect', b.dataset.a === 'defect');
            var extra = $('[data-extra]', box);
            extra.style.display = b.dataset.a === 'defect' ? '' : 'none';
            if (b.dataset.a === 'defect' && !photos[itemId]) photos[itemId] = photoField(box, '[data-ph]');
          };
        });
      });
      $('#isend').onclick = function () {
        var btn = this, missing = d.items.filter(function (it) { return !ans[it.id]; });
        if (missing.length) return ($('#ierr').innerHTML = '<div class="alert danger">Faltan ' + missing.length + ' punto(s) por revisar.</div>');
        btn.disabled = true;
        var answers = d.items.map(function (it) {
          var box = $('[data-item="' + it.id + '"]', main);
          return { itemId: it.id, answer: ans[it.id], comment: ans[it.id] === 'defect' ? val('[data-c]', box) || null : null, photos: ans[it.id] === 'defect' && photos[it.id] ? photos[it.id].list.map(function (p) { return { name: p.name, mimeType: p.mimeType, base64: p.base64 }; }) : [] };
        });
        call('inspections.submit', { vehicleId: vehicleId, odometer: num('#ik') == null ? v.currentOdometer : num('#ik'), signatureName: val('#isg'), durationSeconds: Math.round((Date.now() - started) / 1000), answers: answers }).then(function (r) {
          var color = r.result === 'unfit' ? 'var(--danger)' : r.result === 'fit' ? 'var(--ok)' : 'var(--warn)';
          main.innerHTML = '<div class="stack" style="max-width:640px"><div class="result" style="border-color:' + color + ';color:' + color + '"><div class="big">' + esc(r.resultLabel) + '</div><p>' + esc(v.plate) + '</p></div>'
            + (r.result === 'unfit' ? '<div class="alert danger">El vehículo quedó FUERA DE SERVICIO por un defecto crítico. No lo opere; el taller ya fue notificado.</div>' : '')
            + (r.createdRequests.length ? '<p>Avisos creados: <b>' + esc(r.createdRequests.join(', ')) + '</b></p>' : '') + (r.linkedRequests.length ? '<p class="muted">Ya estaban reportados: ' + esc(r.linkedRequests.join(', ')) + '</p>' : '')
            + '<button class="btn big block" data-go2="inspeccion">Terminar</button></div>';
          $('[data-go2]', main).onclick = function () { go('inspeccion'); };
        }, function (e) { btn.disabled = false; $('#ierr').innerHTML = '<div class="alert danger">' + esc(e.message) + '</div>'; });
      };
    });
  }

  VIEWS['inspeccion-detalle'] = function (main, id) {
    return call('inspections.get', { id: id }).then(function (i) {
      main.innerHTML = '<div class="stack"><p class="small">' + link('vehiculo/' + i.vehicleId, '← ' + esc(i.plate)) + '</p><div class="hero"><div class="row between"><div><div class="plate">' + esc(i.plate) + '</div><p class="muted">' + dt(i.performedAt) + ' · ' + km(i.odometer) + ' · ' + esc(i.signatureName) + '</p></div>' + badge(i.resultLabel, RESULT_TONE[i.result]) + '</div></div>'
        + '<div class="card"><ul class="list">' + i.results.map(function (r) {
          return '<li><div class="row between"><span>' + esc(r.item ? r.item.text : r.itemId) + '</span>' + badge(r.answer === 'ok' ? 'Bien' : r.answer === 'defect' ? 'Falla' : 'No aplica', r.answer === 'defect' ? 'b-danger' : r.answer === 'ok' ? 'b-ok' : '') + '</div>'
            + (r.comment ? '<p class="small">' + esc(r.comment) + '</p>' : '') + (r.request ? '<p class="small muted">Aviso ' + esc(r.request.number) + ' · ' + esc(REQ_STATUS[r.request.status] || r.request.status) + (r.alreadyReported ? ' · ya estaba reportado' : '') + '</p>' : '')
            + ((r.photos && r.photos.length) || (r.request && r.request.photos.length) ? '<div data-ph="' + esc((r.photos || []).concat(r.request ? r.request.photos : []).join(',')) + '"><button class="btn secondary" data-showph>Ver fotos</button></div>' : '') + '</li>';
        }).join('') + '</ul></div></div>';
      $$('[data-showph]', main).forEach(function (b) { b.onclick = function () { var box = b.parentNode; showPhotos(box.dataset.ph.split(','), box); }; });
    });
  };

  VIEWS.cumplimiento = function (main, d0) {
    var d = d0 || today();
    return call('inspections.daily', { day: d, site: S.site }).then(function (r) {
      main.innerHTML = '<div class="stack"><div class="row between"><div><h1>Cumplimiento de inspección</h1><p class="muted">Vehículos operativos que hicieron la inspección pre-operacional.</p></div><input type="date" id="dd" value="' + esc(r.day) + '" style="width:auto"></div>'
        + '<div class="grid c4"><div class="card"><p class="small muted">Cumplimiento</p><p class="stat num">' + pct(r.compliance) + '</p></div><div class="card"><p class="small muted">Inspeccionados</p><p class="stat num">' + r.done + ' / ' + r.expected + '</p></div></div>'
        + '<div class="table-wrap"><table><thead><tr><th>Placa</th><th>Sede</th><th>Estado</th><th>Inspección</th></tr></thead><tbody>'
        + r.vehicles.map(function (v) {
          return '<tr><td>' + link('vehiculo/' + v.id, '<b>' + esc(v.plate) + '</b>') + '</td><td>' + esc(v.site) + '</td><td>' + statusBadge(v.status) + '</td><td>'
            + (v.inspections.length ? v.inspections.map(function (i) { return link('inspeccion-detalle/' + i.id, dt(i.performedAt)) + ' ' + badge(i.resultLabel, RESULT_TONE[i.result]) + ' <span class="small muted">' + esc(i.signatureName) + '</span>'; }).join('<br>') : (v.status === 'operational' || v.status === 'operational_restricted' ? badge('Sin inspección', 'b-warn') : '<span class="muted small">No aplica</span>')) + '</td></tr>';
        }).join('') + '</tbody></table></div></div>';
      $('#dd').onchange = function () { go('cumplimiento/' + this.value); };
    });
  };

  // ── Planes de mantenimiento ──
  VIEWS.planes = function (main, openId) {
    return Promise.all([call('plans.list'), call('vehicles.list', {})]).then(function (res) {
      var plans = res[0], fleet = res[1];
      var pctTxt = function (x, def) { return Math.round((x == null ? def / 100 : Number(x)) * 100) + ' %'; };
      var pctVal = function (x, def) { return x == null ? def : Math.round(Number(x) * 1000) / 10; };
      var interval = function (r) { return [r.intervalDistance ? 'cada ' + km(r.intervalDistance) : '', r.intervalDays ? r.intervalDays + ' días' : ''].filter(Boolean).join(' o '); };
      main.innerHTML = '<div class="stack"><div class="row between"><div><h1>Planes de mantenimiento</h1><p class="muted">Cada plan tiene rutinas (A, B, C…) con su intervalo en km y/o días, lo que ocurra primero. Al cambiar una rutina se recalculan los vehículos del plan; las OT ya generadas no cambian.</p></div><button class="btn" id="np">Nuevo plan</button></div>'
        + plans.map(function (p) {
          return '<details class="card" data-plan="' + esc(p.id) + '"' + (p.id === openId ? ' open' : '') + '><summary class="row between" style="cursor:pointer;list-style:none"><div><b>' + esc(p.code) + '</b> · ' + esc(p.name) + '<div class="small muted">' + p.routines.length + ' rutina(s) · ' + p.vehicles.length + ' vehículo(s)</div></div><span class="small muted">Ver / editar ▾</span></summary>'
            + '<div class="stack" style="margin-top:12px">' + (p.description ? '<p class="muted">' + esc(p.description) + '</p>' : '')
            + '<div class="row"><button class="btn secondary" data-ep="' + esc(p.id) + '">Editar plan</button><button class="btn secondary" data-cp="' + esc(p.id) + '">Copiar</button><button class="btn secondary" data-av="' + esc(p.id) + '">Asignar a vehículos</button><button class="btn secondary" data-nr="' + esc(p.id) + '">Agregar rutina</button><button class="btn secondary" data-dp="' + esc(p.id) + '" style="color:var(--danger)">Eliminar</button></div>'
            + '<div class="table-wrap"><table><thead><tr><th>Rutina</th><th>Intervalo</th><th>Alarma / OT / tolerancia</th><th>Incluye</th><th>Tareas</th><th>Horas</th><th></th></tr></thead><tbody>'
            + p.routines.map(function (r) {
              return '<tr><td><b>' + esc(r.code) + '</b> ' + esc(r.name) + '</td><td>' + esc(interval(r)) + '</td><td class="small">' + esc(pctTxt(r.upcomingAtPct, 80) + ' / ' + pctTxt(r.generateAtPct, 90) + ' / ' + pctTxt(r.tolerancePct, 10)) + '</td><td>' + esc((r.includes || []).join(', ') || '—') + '</td>'
                + '<td class="small">' + (r.tasks || []).slice(0, 4).map(esc).join('<br>') + ((r.tasks || []).length > 4 ? '<br><span class="muted">+' + (r.tasks.length - 4) + ' más</span>' : '') + '</td><td class="num">' + esc(r.estimatedHours == null ? '—' : r.estimatedHours) + '</td>'
                + '<td><div class="row"><button class="btn secondary" data-er="' + esc(r.id) + '" data-p="' + esc(p.id) + '">Editar</button><button class="btn secondary" data-dr="' + esc(r.id) + '" data-c="' + esc(r.code) + '">Quitar</button></div></td></tr>';
            }).join('') + '</tbody></table></div>'
            + '<p class="small"><b>Vehículos:</b> ' + (p.vehicles.length ? p.vehicles.map(function (v) { return link('vehiculo/' + v.id, esc(v.plate)); }).join(', ') : '<span class="muted">ninguno</span>') + '</p></div></details>';
        }).join('') + '</div>';
      var reload = function (pid) { return VIEWS.planes(main, pid).catch(fail); };
      var planById = function (id) { return plans.filter(function (p) { return p.id === id; })[0]; };
      var planForm = function (p) {
        modal(p ? 'Editar plan ' + p.code : 'Nuevo plan', '<div class="grid c2"><label class="field"><span>Código</span><input id="pc" value="' + esc(p ? p.code : '') + '" placeholder="Ej.: CAM-8K"></label><label class="field"><span>Nombre</span><input id="pn" value="' + esc(p ? p.name : '') + '"></label></div>'
          + '<label class="field"><span>Descripción / fuente (manual del fabricante, historial…)</span><textarea id="pd" rows="2">' + esc(p && p.description || '') + '</textarea></label>', 'Guardar', function (m) {
          return call('plans.save', { id: p ? p.id : null, code: val('#pc', m), name: val('#pn', m), description: val('#pd', m) }).then(function (r) { toast('Plan guardado' + (p ? '' : '. Agréguele las rutinas.')); reload(r.id); });
        });
      };
      var routineForm = function (p, r) {
        var others = p.routines.filter(function (x) { return !r || x.id !== r.id; });
        modal(r ? 'Editar rutina ' + r.code + ' · ' + p.code : 'Nueva rutina · ' + p.code,
          '<div class="grid c2"><label class="field"><span>Código</span><input id="rc" value="' + esc(r ? r.code : '') + '" placeholder="A, B, C…"></label><label class="field"><span>Orden</span><input id="rs" inputmode="numeric" value="' + esc(r ? r.sequence : p.routines.length + 1) + '"></label></div>'
          + '<label class="field"><span>Nombre</span><input id="rn" value="' + esc(r ? r.name : '') + '" placeholder="Ej.: Servicio A · cambio de aceite"></label>'
          + '<div class="grid c2"><label class="field"><span>Cada (km)</span><input id="rk" inputmode="numeric" value="' + esc(r && r.intervalDistance || '') + '"></label><label class="field"><span>o cada (días)</span><input id="rd" inputmode="numeric" value="' + esc(r && r.intervalDays || '') + '"></label></div>'
          + (others.length ? '<div><p class="small" style="font-weight:500;margin-bottom:6px">Incluye las rutinas (al hacer esta, se reinician también)</p><div class="row">' + others.map(function (x) { return '<label class="row" style="gap:6px;margin-right:12px"><input type="checkbox" value="' + esc(x.code) + '" style="width:20px;height:20px"' + (r && (r.includes || []).indexOf(x.code) >= 0 ? ' checked' : '') + '>' + esc(x.code) + '</label>'; }).join('') + '</div></div>' : '')
          + '<div class="grid c4"><label class="field"><span>Alarma «próximo» al (%)</span><input id="ru" inputmode="decimal" value="' + esc(pctVal(r && r.upcomingAtPct, 80)) + '"></label>'
          + '<label class="field"><span>Generar la OT al (%)</span><input id="rg" inputmode="decimal" value="' + esc(pctVal(r && r.generateAtPct, 90)) + '"></label>'
          + '<label class="field"><span>Tolerancia antes de «vencido» (%)</span><input id="rtl" inputmode="decimal" value="' + esc(pctVal(r && r.tolerancePct, 10)) + '"></label></div>'
          + '<p class="small muted">Ej.: cada 6.000 km con alarma al 80 % avisa a los 4.800 km; la OT se crea a los 5.400 km (90 %) y se marca vencida pasados los 6.600 km (100 % + 10 %).</p>'
          + '<label class="field"><span>Tareas / actividades (una por línea)</span><textarea id="rt" rows="8">' + esc(r ? (r.tasks || []).join('\n') : '') + '</textarea></label>'
          + '<label class="field"><span>Horas estimadas</span><input id="rh" inputmode="decimal" value="' + esc(r && r.estimatedHours != null ? r.estimatedHours : '') + '"></label>', 'Guardar', function (m) {
          return call('routines.save', { id: r ? r.id : null, planId: p.id, code: val('#rc', m), sequence: num('#rs', m), name: val('#rn', m), intervalDistance: num('#rk', m), intervalDays: num('#rd', m),
            includes: $$('input[type=checkbox]:checked', m).map(function (x) { return x.value; }), tasks: $('#rt', m).value, estimatedHours: val('#rh', m).replace(',', '.'),
            upcomingPct: val('#ru', m), generatePct: val('#rg', m), tolerancePct: val('#rtl', m) })
            .then(function (x) { toast('Rutina guardada · ' + x.vehicles + ' vehículo(s) recalculados' + (x.generated.length ? ' · OT nuevas: ' + x.generated.join(', ') : '')); reload(p.id); });
        });
      };
      $('#np').onclick = function () { planForm(null); };
      $$('[data-ep]', main).forEach(function (b) { b.onclick = function () { planForm(planById(b.dataset.ep)); }; });
      $$('[data-nr]', main).forEach(function (b) { b.onclick = function () { routineForm(planById(b.dataset.nr), null); }; });
      $$('[data-er]', main).forEach(function (b) { b.onclick = function () { var p = planById(b.dataset.p); routineForm(p, p.routines.filter(function (x) { return x.id === b.dataset.er; })[0]); }; });
      $$('[data-dr]', main).forEach(function (b) {
        b.onclick = function () {
          var pid = b.closest('[data-plan]').dataset.plan;
          if (confirm('¿Quitar la rutina ' + b.dataset.c + ' del plan? Los vehículos dejan de llevar su control (las OT ya generadas se conservan).')) call('routines.delete', { id: b.dataset.dr }).then(function () { toast('Rutina quitada'); reload(pid); }, fail);
        };
      });
      $$('[data-cp]', main).forEach(function (b) {
        b.onclick = function () {
          var p = planById(b.dataset.cp);
          modal('Copiar ' + p.code, '<p class="muted">Crea un plan nuevo con las mismas rutinas y tareas, para ajustarlo.</p><div class="grid c2"><label class="field"><span>Código nuevo</span><input id="cc"></label><label class="field"><span>Nombre</span><input id="cn" value="' + esc(p.name + ' (copia)') + '"></label></div>', 'Copiar', function (m) {
            return call('plans.copy', { id: p.id, code: val('#cc', m), name: val('#cn', m) }).then(function (r) { toast('Plan copiado'); reload(r.id); });
          });
        };
      });
      $$('[data-dp]', main).forEach(function (b) {
        b.onclick = function () { var p = planById(b.dataset.dp); if (confirm('¿Eliminar el plan ' + p.code + '?')) call('plans.delete', { id: p.id }).then(function () { toast('Plan eliminado'); reload(); }, fail); };
      });
      $$('[data-av]', main).forEach(function (b) {
        b.onclick = function () {
          var p = planById(b.dataset.av);
          var names = {}; plans.forEach(function (x) { names[x.id] = x.code; });
          modal('Asignar ' + p.code + ' a vehículos', '<p class="small muted">Marque los vehículos que deben llevar este plan. La línea base de cada rutina es el último preventivo cerrado; si no hay, el kilometraje actual (luego se puede corregir en la hoja de vida).</p>'
            + fleet.map(function (v) { var cur = (plans.filter(function (x) { return x.vehicles.some(function (y) { return y.id === v.id; }); })[0] || {}).code; return '<label class="row" style="gap:10px;padding:4px 0"><input type="checkbox" value="' + esc(v.id) + '" style="width:20px;height:20px"' + (cur === p.code ? ' checked disabled' : '') + '><b style="min-width:80px">' + esc(v.plate) + '</b><span class="small muted">' + esc(v.model) + ' · ' + esc(v.site) + (cur ? ' · plan actual ' + esc(cur) : ' · sin plan') + '</span></label>'; }).join(''), 'Asignar', function (m) {
            var ids = $$('input[type=checkbox]:checked:not(:disabled)', m).map(function (x) { return x.value; });
            if (!ids.length) throw { message: 'Marque al menos un vehículo' };
            return call('plans.assign', { planId: p.id, vehicleIds: ids }).then(function (r) { toast(r.changed + ' vehículo(s) con el plan ' + p.code + (r.generated.length ? ' · OT nuevas: ' + r.generated.join(', ') : '')); reload(p.id); });
          });
        };
      });
    });
  };

  // ── Disponibilidad (registro diario en días hábiles) ──
  var MARK = { D: 'Disponible', C: 'FDS correctivo', P: 'FDS preventivo', S: 'Siniestro', A: 'FDS administrativo' };
  var MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  function monthName(m) { return MONTHS[Number(m.slice(5, 7)) - 1] + ' ' + m.slice(0, 4); }
  VIEWS.disponibilidad = function (main, month0) {
    var month = month0 || today().slice(0, 7), site = S.site;
    return call('availability.month', { month: month, site: site }).then(function (r) {
      var f = r.fleet, edit = can('vehicle.change_status');
      var wd = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
      var head = r.days.map(function (d) { var x = new Date(d + 'T12:00:00'); return '<th class="dcell" title="' + day(d) + '">' + wd[x.getDay()] + '<br>' + Number(d.slice(8)) + '</th>'; }).join('');
      var rows = r.vehicles.map(function (v) {
        return '<tr><td class="sticky">' + link('vehiculo/' + v.id, '<b>' + esc(v.plate) + '</b>') + '<div class="small muted">' + esc(v.site) + '</div></td>'
          + r.days.map(function (d) {
            var m = v.marks[d];
            if (!m) return '<td class="dcell"></td>';
            return '<td class="dcell m-' + m.mark + (m.corrected ? ' fixed' : '') + (edit ? ' click' : '') + '" data-v="' + esc(v.id) + '" data-p="' + esc(v.plate) + '" data-d="' + d + '" data-m="' + m.mark + '" title="' + esc(day(d) + ' · ' + MARK[m.mark] + (m.note ? ' · ' + m.note : '')) + '">' + (m.mark === 'D' ? '' : m.mark) + '</td>';
          }).join('')
          + '<td class="num">' + v.c + '</td><td class="num">' + v.p + '</td><td class="num"><b>' + pct(v.availability) + '</b></td></tr>';
      }).join('');
      var drawTrend = function (trend) {
        if (!$('#trend', main) || trend.length < 2) return;
        $('#trend', main).innerHTML = '<div class="card"><h2>Tendencia ' + month.slice(0, 4) + '</h2><div class="bars">' + trend.map(function (t) {
        var h = t.availability == null ? 0 : Math.max(4, Math.round((t.availability - 0.7) / 0.3 * 100));
          return '<a href="#" data-go="disponibilidad/' + t.month + '" class="bar' + (t.month === month ? ' on' : '') + '" title="' + esc(monthName(t.month) + ': ' + pct(t.availability)) + '"><span class="v">' + pct(t.availability) + '</span><span class="b" style="height:' + Math.min(100, h) + '%"></span><span class="l">' + MONTHS[Number(t.month.slice(5)) - 1].slice(0, 3) + '</span></a>';
        }).join('') + '</div></div>';
      };
      var prev = (function () { var y = Number(month.slice(0, 4)), m = Number(month.slice(5)) - 1; if (!m) { y--; m = 12; } return y + '-' + String(m).padStart(2, '0'); })();
      var next = (function () { var y = Number(month.slice(0, 4)), m = Number(month.slice(5)) + 1; if (m > 12) { y++; m = 1; } return y + '-' + String(m).padStart(2, '0'); })();
      var pol = r.policy.includePreventive ? 'Se descuentan las paradas correctivas y las preventivas.' : 'Se descuentan solo las paradas correctivas; las preventivas se muestran pero no restan (política ' + month.slice(0, 4) + ').';
      main.innerHTML = '<div class="stack"><div class="row between"><div><h1>Disponibilidad de flota</h1><p class="muted">Registro diario en días hábiles: lunes a sábado, sin domingos ni festivos. ' + esc(pol) + '</p></div>'
        + '<div class="row">' + (edit ? '<label class="btn secondary" style="cursor:pointer">Cargar cuadro Excel<input type="file" id="cx" accept=".xls,.xlsx" style="display:none"></label>' : '') + '<button class="btn secondary" id="gs">Exportar a Google Sheets</button><button class="btn secondary" id="csv">Descargar CSV</button>' + (can('admin.settings') ? '<button class="btn secondary" id="pol">Política</button>' : '') + '</div></div>'
        + '<div class="row"><button class="btn secondary" data-go2="' + prev + '">←</button><input type="month" id="mm" value="' + month + '" style="width:auto"><button class="btn secondary" data-go2="' + next + '"' + (next > today().slice(0, 7) ? ' disabled' : '') + '>→</button>'
        + (site ? '<span class="badge b-brand">' + esc(siteLabel()) + '</span>' : '') + '</div>'
        + '<div class="grid c4"><div class="card"><p class="small muted">Disponibilidad ' + esc(monthName(month)) + '</p><p class="stat num" style="color:' + (f.availability != null && f.availability < 0.95 ? 'var(--warn)' : 'var(--ok)') + '">' + pct(f.availability) + '</p><p class="small muted">Meta ≥ 95 %</p></div>'
        + '<div class="card"><p class="small muted">' + (r.policy.includePreventive ? 'Sin contar preventivos' : 'Si se descontaran preventivos') + '</p><p class="stat num">' + pct(r.policy.includePreventive ? f.withoutPreventive : f.withPreventive) + '</p><p class="small muted">referencia</p></div>'
        + '<div class="card"><p class="small muted">Días FDS correctivo / preventivo</p><p class="stat num">' + f.correctiveDays + ' / ' + f.preventiveDays + '</p><p class="small muted">de ' + f.requiredDays + ' vehículo-días</p></div>'
        + '<div class="card"><p class="small muted">Días hábiles del mes</p><p class="stat num">' + r.days.length + '</p><p class="small muted">' + f.vehicles + ' vehículo(s)</p></div></div>'
        + '<div id="trend"><div class="card muted small">Cargando la tendencia del año…</div></div>'
        + '<div class="row small"><span class="legend m-D"></span>Disponible <span class="legend m-C">C</span>FDS correctivo <span class="legend m-P">P</span>FDS preventivo <span class="legend m-S">S</span>Siniestro <span class="legend m-A">A</span>Administrativo <span class="legend fixed"></span>Corregido a mano / cuadro' + (edit ? ' · <b>toque un día para corregirlo</b>' : '') + '</div>'
        + (rows ? '<div class="table-wrap"><table class="avail"><thead><tr><th class="sticky">Placa</th>' + head + '<th>C</th><th>P</th><th>Disp.</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '<div class="card muted">Sin vehículos activos en el mes.</div>')
        + '</div>';
      $$('[data-go2]', main).forEach(function (b) { b.onclick = function () { go('disponibilidad/' + b.dataset.go2); }; });
      // La tendencia del año (12 cálculos) llega después, sin frenar la pantalla del mes.
      call('availability.year', { year: Number(month.slice(0, 4)), site: site }).then(drawTrend, function () { if ($('#trend', main)) $('#trend', main).innerHTML = ''; });
      $('#mm').onchange = function () { if (this.value) go('disponibilidad/' + this.value); };
      $('#csv').onclick = function () {
        var lines = [['Placa', 'Sede'].concat(r.days).concat(['FDS correctivo', 'FDS preventivo', 'Disponibilidad']).join(';')];
        r.vehicles.forEach(function (v) { lines.push([v.plate, v.site].concat(r.days.map(function (d) { var m = v.marks[d]; return !m ? '' : m.mark === 'D' ? '' : m.mark === 'C' || m.mark === 'P' ? 'FDS-' + m.mark : m.mark; })).concat([v.c, v.p, v.availability == null ? '' : String(Math.round(v.availability * 1000) / 10).replace('.', ',') + '%']).join(';')); });
        lines.push(['FLOTA', ''].concat(r.days.map(function () { return ''; })).concat([f.correctiveDays, f.preventiveDays, f.availability == null ? '' : String(Math.round(f.availability * 1000) / 10).replace('.', ',') + '%']).join(';'));
        var a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
        a.download = 'Disponibilidad ' + month + '.csv'; document.body.appendChild(a); a.click(); a.remove();
      };
      $('#gs').onclick = function () {
        var w = window.open('', '_blank');
        call('availability.export', { month: month, site: site }).then(function (x) { if (w) w.location.href = x.url; else toast('Hoja creada en la carpeta CMMS OLAST: ' + x.url); }, function (e) { if (w) w.close(); fail(e); });
      };
      if ($('#pol')) $('#pol').onclick = function () {
        modal('Política de disponibilidad', '<p>En 2026 el registro <b>no descuenta las paradas preventivas</b>, igual que el cuadro que se lleva este año. Para incluirlas a partir de un año (sin cambiar los meses anteriores), indíquelo aquí.</p>'
          + '<label class="field"><span>Descontar preventivos desde el año</span><select id="py">' + opts({ 2027: '2027', 2028: '2028', 2029: '2029' }, String(r.policy.includePreventiveFrom || ''), 'Nunca (solo correctivas)') + '</select></label>', 'Guardar', function (m) {
          return call('availability.policy', { fromYear: val('#py', m) || null }).then(function () { toast('Política guardada'); VIEWS.disponibilidad(main, month); });
        });
      };
      if ($('#cx')) $('#cx').onchange = function () {
        var file = this.files && this.files[0]; if (!file) return;
        fileBase64(file).then(function (b64) { return call('availability.import', { filename: file.name, base64: b64 }); }).then(function (x) {
          modal('Cuadro cargado', '<p>' + x.vehicles + ' vehículo(s) · ' + x.days + ' día(s) registrados.</p><div class="table-wrap"><table><thead><tr><th>Mes</th><th>Vehículos</th><th>FDS correctivo</th><th>FDS preventivo</th><th>Según el cuadro</th></tr></thead><tbody>'
            + x.months.map(function (m) { return '<tr><td>' + esc(monthName(m.month)) + '</td><td class="num">' + m.vehicles + '</td><td class="num">' + m.correctiveDays + '</td><td class="num">' + m.preventiveDays + '</td><td class="num">' + pct(m.availability) + '</td></tr>'; }).join('') + '</tbody></table></div>'
            + x.warnings.map(function (w) { return '<div class="alert warn">' + esc(w) + '</div>'; }).join(''));
          VIEWS.disponibilidad(main, month);
        }, fail);
      };
      if (edit) $$('td.click', main).forEach(function (td) {
        td.onclick = function () {
          var d = td.dataset;
          modal(d.p + ' · ' + day(d.d), '<p class="muted">Hoy: ' + esc(MARK[d.m]) + (td.classList.contains('fixed') ? ' (corregido)' : ' (según los estados del vehículo)') + '</p>'
            + '<label class="field"><span>Registrar como</span><select id="mk">' + opts({ D: MARK.D, C: MARK.C, P: MARK.P, S: MARK.S, A: MARK.A, '': 'Quitar corrección (volver al cálculo)' }, td.classList.contains('fixed') ? d.m : (d.m === 'D' ? 'C' : 'D')) + '</select></label>'
            + '<label class="field"><span>Motivo (OT, taller, observación)</span><input id="mn"></label>', 'Guardar', function (m) {
            return call('availability.mark', { vehicleId: d.v, day: d.d, mark: val('#mk', m) || null, note: val('#mn', m) || null }).then(function () { toast('Día registrado'); VIEWS.disponibilidad(main, month); });
          });
        };
      });
    });
  };

  // ── Ituran ──
  VIEWS.ituran = function (main) {
    return call('ituran.status').then(function (st) {
      var last = st.last, s = last ? last.summary : null;
      var list = function (title, rows, fmt, tone) { return rows && rows.length ? '<div class="alert ' + tone + '"><b>' + esc(title) + ' (' + rows.length + '):</b> ' + rows.map(fmt).join(' · ') + '</div>' : ''; };
      main.innerHTML = '<div class="stack"><div class="row between"><div><h1>Kilometraje Ituran</h1><p class="muted">El reporte diario «Vehicles_Management» llega a gerencia@olast.co. El CMMS lo busca cada 15 minutos desde las ' + esc(st.schedule.start) + ' y avisa a las ' + esc(st.schedule.deadline) + ' si no llegó.</p></div>'
        + '<div class="row"><button class="btn" id="chk">Revisar el correo ahora</button><label class="btn secondary" style="cursor:pointer">Cargar Excel manualmente<input type="file" id="up" accept=".xls,.xlsx" style="display:none"></label></div></div>'
        + (s ? '<div class="card"><h2>Último reporte · ' + dt(last.receivedAt) + '</h2><p class="muted small">' + esc(last.filename || '') + ' · ' + (last.source === 'ituran_email' ? 'leído del correo' : 'cargado manualmente') + '</p>'
          + '<div class="grid c4" style="margin:12px 0"><div><p class="small muted">En el reporte</p><p class="stat num">' + s.vehicles + '</p></div><div><p class="small muted">Actualizados</p><p class="stat num" style="color:var(--ok)">' + s.updated.length + '</p></div><div><p class="small muted">Sin cambio</p><p class="stat num">' + s.unchanged.length + '</p></div><div><p class="small muted">OT preventivas</p><p class="stat num">' + s.pmGenerated.length + '</p></div></div>'
          + list('A validar', s.flagged, function (x) { return esc(x.plate) + ' ' + km(x.km); }, 'warn') + list('Rechazados (menor al vigente)', s.rejected, function (x) { return esc(x.plate) + ' ' + km(x.km) + ' vs ' + km(x.current); }, 'danger')
          + list('Placas que no están en la flota', s.unknownPlates, function (x) { return esc(x.plate) + ' ' + km(x.km) + (can('vehicle.edit') ? ' <a href="#" data-new="' + esc(x.plate) + '" data-km="' + esc(x.km) + '">Ingresar a la flota</a>' : ''); }, 'warn') + list('OT generadas', s.pmGenerated, function (x) { return esc(x); }, 'ok') + '</div>' : '<div class="card muted">Aún no se ha procesado ningún reporte.</div>')
        + '<div class="card"><h2>Historial</h2><div class="table-wrap"><table><thead><tr><th>Recibido</th><th>Origen</th><th>Estado</th><th>Resultado</th></tr></thead><tbody>'
        + st.history.map(function (h) { var x = h.summary || {}; return '<tr><td>' + dt(h.receivedAt) + '</td><td>' + (h.source === 'ituran_email' ? 'Correo' : 'Carga manual') + '</td><td>' + badge(h.status === 'processed' ? 'Procesado' : 'Error', h.status === 'processed' ? 'b-ok' : 'b-danger') + '</td><td class="small">' + (x.error ? esc(x.error) : (x.updated ? x.updated.length : 0) + ' actualizados · ' + (x.flagged ? x.flagged.length : 0) + ' a validar') + '</td></tr>'; }).join('')
        + '</tbody></table></div></div></div>';
      $$('[data-new]', main).forEach(function (a) { a.onclick = function (e) { e.preventDefault(); e.stopPropagation(); vehicleForm(null, { plate: a.dataset.new, km: a.dataset.km }); }; });
      $('#chk').onclick = function () {
        call('ituran.checkMail').then(function (r) {
          if (r.error) return toast('Error leyendo el correo: ' + r.error, 'danger');
          toast(r.found ? 'Reportes encontrados: ' + r.found + ' · procesados nuevos: ' + r.imported.length : 'No hay reportes nuevos en el correo (últimos 3 días)', r.found ? 'ok' : 'warn');
          VIEWS.ituran(main);
        }, fail);
      };
      $('#up').onchange = function () {
        var f = this.files && this.files[0]; if (!f) return;
        fileBase64(f).then(function (b64) { return call('ituran.upload', { filename: f.name, base64: b64 }); }).then(function (r) { toast(r.updated.length + ' vehículo(s) actualizados'); VIEWS.ituran(main); }, fail);
      };
    });
  };

  // ── Configuración ──
  VIEWS.configuracion = function (main) {
    return call('settings.get').then(function (c) {
      main.innerHTML = '<div class="stack" style="max-width:720px"><div><h1>Configuración</h1><p class="muted">Ajustes generales del CMMS (solo administrador).</p></div>'
        + '<div class="card stack"><h2>Alertas por correo</h2><p class="muted small">Las alarmas (preventivos por vencer, defectos críticos, avisos de falla, reporte de Ituran) llegan a los usuarios con el permiso correspondiente que tengan correo. Aquí puede agregar otros buzones que también las reciben, separados por coma.</p>'
        + '<label class="field"><span>Destinatarios adicionales</span><textarea id="cr" rows="2">' + esc(c.extraRecipients) + '</textarea></label></div>'
        + '<div class="card stack"><h2>Reporte de Ituran</h2><p class="muted small">Solo se leen los correos de este remitente con el archivo Vehicles_Management.</p>'
        + '<label class="field"><span>Remitente</span><input id="cf" type="email" value="' + esc(c.ituranFrom) + '"></label></div>'
        + '<div class="card"><h2>Disponibilidad</h2><p class="muted small">' + (c.includePreventiveFrom ? 'Se descuentan las paradas preventivas desde ' + c.includePreventiveFrom + '.' : 'No se descuentan las paradas preventivas (política 2026).') + ' Se cambia en Disponibilidad → Política.</p></div>'
        + '<div><button class="btn" id="cs">Guardar</button></div>'
        + '<div class="card stack"><h2>Velocidad y datos</h2><p class="muted small">El CMMS guarda en la memoria rápida de Google las tablas que consulta (hasta 30 minutos) y la actualiza sola cada vez que alguien guarda algo desde el CMMS. Si alguien editó la hoja de cálculo a mano, pulse aquí para que se vea de inmediato.</p><div><button class="btn secondary" id="rl">Recargar datos de la hoja</button></div></div></div>';
      $('#rl').onclick = function () { call('settings.reload').then(function () { SEEN = {}; toast('Datos recargados desde la hoja'); }, fail); };
      $('#cs').onclick = function () {
        call('settings.save', { extraRecipients: val('#cr'), ituranFrom: val('#cf') }).then(function () { toast('Configuración guardada'); }, fail);
      };
    });
  };

  // ── Usuarios ──
  VIEWS.usuarios = function (main) {
    return call('users.list').then(function (rows) {
      main.innerHTML = '<div class="stack"><div class="row between"><div><h1>Usuarios</h1><p class="muted">Cada persona ingresa con usuario y clave. Al crear o restablecer una clave, el usuario debe cambiarla al ingresar.</p></div><button class="btn" id="nu">Nuevo usuario</button></div>'
        + '<div class="table-wrap"><table><thead><tr><th>Nombre</th><th>Usuario</th><th>Rol</th><th>Sedes</th><th>Estado</th><th>Último ingreso</th><th></th></tr></thead><tbody>'
        + rows.map(function (u) {
          return '<tr><td><b>' + esc(u.fullName) + '</b><div class="small muted">' + esc(u.email || '') + '</div></td><td>' + esc(u.username) + '</td><td>' + esc(u.roleName) + '</td><td class="small">' + (u.siteIds ? u.siteIds.map(function (s) { var x = S.cat.sites.filter(function (y) { return y.id === s; })[0]; return esc(x ? x.name : s); }).join(', ') : 'Todas') + '</td>'
            + '<td>' + (u.active ? (u.locked ? badge('Bloqueado', 'b-danger') : badge('Activo', 'b-ok')) : badge('Inactivo', '')) + '</td><td class="small">' + dt(u.lastLoginAt) + '</td><td><button class="btn secondary" data-ed="' + esc(u.id) + '">Editar</button></td></tr>';
        }).join('') + '</tbody></table></div></div>';
      $('#nu').onclick = function () { userForm(null); };
      $$('[data-ed]', main).forEach(function (b) { b.onclick = function () { userForm(rows.filter(function (u) { return u.id === b.dataset.ed; })[0]); }; });
    });
    function userForm(u) {
      var sites = S.cat.sites.map(function (s) { return '<label class="row" style="gap:8px"><input type="checkbox" value="' + esc(s.id) + '" style="width:20px;height:20px"' + (u && u.siteIds && u.siteIds.indexOf(s.id) >= 0 ? ' checked' : '') + '>' + esc(s.name) + '</label>'; }).join('');
      var m = modal(u ? 'Editar usuario' : 'Nuevo usuario', '<label class="field"><span>Nombre completo</span><input id="uf" value="' + esc(u ? u.fullName : '') + '"></label>'
        + '<label class="field"><span>Usuario (sin espacios)</span><input id="uu" autocapitalize="none" value="' + esc(u ? u.username : '') + '"></label>'
        + '<label class="field"><span>Correo (para recibir alertas)</span><input id="ue" type="email" value="' + esc(u && u.email || '') + '"></label>'
        + '<label class="field"><span>Rol</span><select id="ur">' + opts(ROLES, u ? u.role : 'driver') + '</select></label>'
        + '<div id="us"><p class="small" style="font-weight:500">Sedes</p>' + sites + '</div>'
        + '<label class="field"><span>' + (u ? 'Nueva clave (dejar vacío para no cambiarla)' : 'Clave temporal (mínimo 4 caracteres)') + '</span><input id="up" value="' + (u ? '' : String(Math.floor(1000 + Math.random() * 9000))) + '"></label>'
        + (u ? '<label class="row" style="gap:8px"><input type="checkbox" id="ua" style="width:20px;height:20px"' + (u.active ? ' checked' : '') + '>Activo</label>' : ''), 'Guardar', function (mm) {
        var pw = val('#up', mm);
        return call('users.save', { id: u ? u.id : null, fullName: val('#uf', mm), username: val('#uu', mm), email: val('#ue', mm) || null, role: val('#ur', mm), siteIds: $$('#us input:checked', mm).map(function (x) { return x.value; }), password: pw || undefined, active: u ? $('#ua', mm).checked : undefined })
          .then(function () { toast(pw ? 'Guardado. Entregue la clave «' + pw + '» en persona.' : 'Usuario guardado'); render(); });
      });
      var sync = function () { $('#us', m).style.display = GLOBAL_ROLES.indexOf(val('#ur', m)) >= 0 ? 'none' : ''; };
      $('#ur', m).onchange = sync; sync();
    }
  };

  // ───────── Arranque ─────────
  try {
    google.script.history.setChangeHandler(function (e) { S.route = (e.location.hash || 'inicio').replace(/^#?\/?/, '').split('/'); if (S.me) render(); });
    google.script.url.getLocation(function (l) { START = l.hash || ''; });
  } catch (e) { /* fuera de Apps Script */ }
  if (S.token) {
    boot(false).catch(function () { S.token = null; store.set(null); renderLogin(); });
  } else renderLogin();
})();
