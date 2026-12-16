{
'use strict';
const $ = id => document.getElementById(id);
const DB_NAME = 'hikemap', DB_VER = 1;
const DEMO = location.hash === '#demo';

/* ---------- IndexedDB ---------- */
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('tiles'); d.createObjectStore('meta'); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
function idbGet(store, key) {
  return db().then(d => new Promise((res, rej) => {
    const q = d.transaction(store).objectStore(store).get(key);
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  }));
}
function idbPutMany(store, entries) {
  return db().then(d => new Promise((res, rej) => {
    const tx = d.transaction(store, 'readwrite'); const os = tx.objectStore(store);
    for (const [k, v] of entries) os.put(v, k);
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
  }));
}
function idbClear(store) {
  return db().then(d => new Promise((res, rej) => {
    const tx = d.transaction(store, 'readwrite'); tx.objectStore(store).clear();
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
  }));
}

/* ---------- small helpers ---------- */
let toastT = 0;
function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hide');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hide'), ms);
}
const fmtDist = m => m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + 'km' : Math.round(m) + 'm';
const isStandalone = () => window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/* ---------- import a map bundle (zip) ---------- */
function setProg(frac, txt) {
  $('prog').classList.remove('hide');
  $('progBar').firstElementChild.style.width = Math.round(frac * 100) + '%';
  $('progTxt').textContent = txt;
}
function showErr(msg) { const e = $('wErr'); e.textContent = msg; e.classList.remove('hide'); }

async function importZip(file) {
  $('wErr').classList.add('hide');
  if (!file) return;
  try {
    setProg(0.02, `파일 읽는 중… ${file.name} (${(file.size / 1048576).toFixed(1)}MB)`);
    const buf = new Uint8Array(await file.arrayBuffer());
    setProg(0.08, '압축 푸는 중…');
    const files = fflate.unzipSync(buf);
    const manRaw = files['manifest.json'];
    if (!manRaw) throw new Error('지도 묶음 파일이 아니에요 (manifest.json 없음).');
    const man = JSON.parse(new TextDecoder().decode(manRaw));
    if (man.format !== 'hikemap-1') throw new Error('지원하지 않는 지도 묶음 형식이에요.');
    const keys = Object.keys(files).filter(k => k.endsWith('.webp'));
    if (!keys.length) throw new Error('지도 조각이 들어 있지 않아요.');
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) {}
    setProg(0.1, '이전 지도 정리 중…');
    await idbClear('tiles');
    const B = 200;
    for (let i = 0; i < keys.length; i += B) {
      const batch = keys.slice(i, i + B).map(k => [k.replace(/\.webp$/, ''), files[k].slice().buffer]);
      await idbPutMany('tiles', batch);
      setProg(0.1 + 0.88 * Math.min(1, (i + B) / keys.length), `지도 저장 중… ${Math.min(i + B, keys.length)} / ${keys.length}`);
    }
    man.importedAt = new Date().toISOString();
    man.bytes = buf.length;
    await idbPutMany('meta', [['manifest', man]]);
    setProg(1, '완료! 지도를 여는 중…');
    setTimeout(() => location.reload(), 500);
  } catch (e) {
    console.error(e);
    $('prog').classList.add('hide');
    showErr('불러오지 못했어요: ' + (e && e.message ? e.message : e) + ' 저장 공간이 부족하면 다른 앱 데이터를 정리한 뒤 다시 시도해 주세요.');
  }
}
$('zip').addEventListener('change', e => { importZip(e.target.files[0]); e.target.value = ''; });
$('zip2').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; closeSheet(); showWelcome(); importZip(f); });

function showWelcome() {
  $('welcome').classList.remove('hide');
  if (isIOS && !isStandalone()) $('installHint').classList.remove('hide');
}

/* ---------- map ---------- */
let map, man, baseLayer, overlays = [], meMarker, accCircle, tapPin;
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const IdbLayer = L.GridLayer.extend({
  _initTile(tile) {
    L.GridLayer.prototype._initTile.call(this, tile);
    const s = this.getTileSize();               // 1px overlap (with normal blending) hides hairline seams
    tile.style.width = (s.x + 1) + 'px'; tile.style.height = (s.y + 1) + 'px';
  },
  createTile(coords, done) {
    const img = document.createElement('img');
    img.alt = ''; img.setAttribute('role', 'presentation');
    const key = `${this.options.layerId}/${coords.z}/${coords.x}/${coords.y}`;
    idbGet('tiles', key).then(data => {
      if (!data) { img.src = BLANK; img.style.visibility = 'hidden'; done(null, img); return; }
      const url = URL.createObjectURL(new Blob([data], { type: 'image/webp' }));
      img.onload = () => { URL.revokeObjectURL(url); done(null, img); };
      img.onerror = () => { URL.revokeObjectURL(url); done(null, img); };
      img.src = url;
    }).catch(err => { img.style.visibility = 'hidden'; done(err, img); });
    return img;
  }
});

function boundsOf(b, pad = 0) {
  const dl = (b[2] - b[0]) * pad, dn = (b[3] - b[1]) * pad;
  return L.latLngBounds([b[0] - dl, b[1] - dn], [b[2] + dl, b[3] + dn]);
}

function startMap() {
  const mb = boundsOf(man.bounds, 0.15);
  map = L.map('map', {
    zoomControl: false, minZoom: 11, maxZoom: 18, maxBounds: mb, maxBoundsViscosity: 0.8,
    zoomSnap: 0.5, wheelPxPerZoomLevel: 90, tapTolerance: 20, attributionControl: true
  });
  map.attributionControl.setPrefix(false);
  map.attributionControl.addAttribution('지도 © 국립공원공단 · 기준점 © OpenStreetMap');
  L.control.scale({ metric: true, imperial: false, maxWidth: 110 }).addTo(map);
  for (const ly of man.layers) {
    const layer = new IdbLayer({
      layerId: ly.id, bounds: boundsOf(ly.bounds), minZoom: 11, maxZoom: 18,
      minNativeZoom: ly.minZoom, maxNativeZoom: ly.maxNativeZoom, keepBuffer: 3,
      updateWhenZooming: false, className: 'ly-' + ly.role
    });
    if (ly.role === 'base') baseLayer = layer; else overlays.push(layer);
  }
  baseLayer.addTo(map);
  overlays.forEach(o => o.addTo(map));
  let view = null;
  try { view = JSON.parse(localStorage.getItem('hikemap.view') || 'null'); } catch (e) {}
  if (view && mb.contains([view.lat, view.lng])) map.setView([view.lat, view.lng], view.z);
  else map.setView(man.center, man.zoom || 14);
  map.on('moveend', () => {
    const c = map.getCenter();
    try { localStorage.setItem('hikemap.view', JSON.stringify({ lat: c.lat, lng: c.lng, z: map.getZoom() })); } catch (e) {}
  });
  map.on('dragstart', () => setFollow(false));
  map.on('click', onTap);

  let mode = 'base';
  try { mode = localStorage.getItem('hikemap.mode') || 'base'; } catch (e) {}
  let blend = 55;
  try { blend = +(localStorage.getItem('hikemap.blend') || 55); } catch (e) {}
  $('blend').value = blend;
  setMode(mode);
  $('mBase').onclick = () => setMode('base');
  $('mMix').onclick = () => setMode('mix');
  $('mSketch').onclick = () => setMode('sketch');
  $('blend').oninput = e => { overlays.forEach(o => o.setOpacity(e.target.value / 100)); try { localStorage.setItem('hikemap.blend', e.target.value); } catch (er) {} };

  ['top', 'side', 'status'].forEach(id => $(id).classList.remove('hide'));
  startGPS();
}

function setMode(m) {
  const ids = { base: 'mBase', mix: 'mMix', sketch: 'mSketch' };
  for (const k in ids) $(ids[k]).setAttribute('aria-pressed', String(k === m));
  $('blendBox').classList.toggle('hide', m !== 'mix');
  const op = m === 'base' ? 0 : m === 'sketch' ? 1 : $('blend').value / 100;
  overlays.forEach(o => o.setOpacity(op));
  baseLayer.setOpacity(1);
  try { localStorage.setItem('hikemap.mode', m); } catch (e) {}
  if (m === 'sketch') toast('약도는 위치 오차가 수십 m 날 수 있어요. 정확한 위치는 안내지도로 보세요.', 3800);
}

/* ---------- tap: straight-line distance from me ---------- */
function onTap(e) {
  if (tapPin) { map.removeLayer(tapPin); tapPin = null; return; }
  tapPin = L.marker(e.latlng, { icon: L.divIcon({ className: '', html: '<div class="pin"></div>', iconSize: [0, 0] }) }).addTo(map);
  let html = '';
  if (lastFix) {
    const here = L.latLng(lastFix.lat, lastFix.lng);
    const d = here.distanceTo(e.latlng);
    const brg = bearing(here, e.latlng);
    html = `내 위치에서 <b>${fmtDist(d)}</b> · ${dirName(brg)}쪽<br><small>직선거리예요. 실제 산길은 더 길어요.</small>`;
  } else html = '위치가 잡히면 내 위치에서의 직선거리를 보여줘요.';
  tapPin.bindPopup(html, { closeButton: false, offset: [0, -6] }).openPopup();
  tapPin.on('popupclose', () => { if (tapPin) { map.removeLayer(tapPin); tapPin = null; } });
}
function bearing(a, b) {
  const r = Math.PI / 180, y = Math.sin((b.lng - a.lng) * r) * Math.cos(b.lat * r);
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lng - a.lng) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}
const dirName = d => ['북', '북동', '동', '남동', '남', '남서', '서', '북서'][Math.round(d / 45) % 8];

/* ---------- GPS ---------- */
let watchId = null, lastFix = null, follow = false, firstFix = true, heading = null, staleT = 0;
function meIcon() {
  return L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="me"><div class="cone hide"><i></i></div><b></b></div>' });
}
function startGPS() {
  if (DEMO) return startDemo();
  if (!('geolocation' in navigator)) { setStatus('bad', '이 기기는 위치를 쓸 수 없어요', ''); return; }
  stopGPS();
  watchId = navigator.geolocation.watchPosition(onFix, onGeoErr, { enableHighAccuracy: true, maximumAge: 3000, timeout: 30000 });
}
function stopGPS() { if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; } }
function onFix(p) {
  const c = p.coords;
  lastFix = { lat: c.latitude, lng: c.longitude, acc: c.accuracy, alt: c.altitude, altAcc: c.altitudeAccuracy, t: p.timestamp || Date.now(), gpsHeading: c.heading, speed: c.speed };
  const ll = [lastFix.lat, lastFix.lng];
  if (!meMarker) {
    accCircle = L.circle(ll, { radius: lastFix.acc, color: '#1a73e8', weight: 1.5, opacity: .6, fillColor: '#1a73e8', fillOpacity: .12, interactive: false }).addTo(map);
    meMarker = L.marker(ll, { icon: meIcon(), interactive: false, zIndexOffset: 1000 }).addTo(map);
  } else { meMarker.setLatLng(ll); accCircle.setLatLng(ll); accCircle.setRadius(lastFix.acc); }
  const el = meMarker.getElement(); if (el) el.firstElementChild.classList.remove('stale');
  clearTimeout(staleT); staleT = setTimeout(() => { const e2 = meMarker && meMarker.getElement(); if (e2) e2.firstElementChild.classList.add('stale'); renderStatus(); }, 30000);
  const inside = boundsOf(man.bounds).contains(ll);
  if (firstFix) {
    firstFix = false;
    if (inside) { map.setView(ll, Math.max(map.getZoom(), 15)); setFollow(true); }
    else toast('지금은 지도 범위 밖에 있어요. 산에 들어가면 위치가 지도에 나타나요.', 4200);
  } else if (follow && inside) map.panTo(ll, { animate: true, duration: .5 });
  if (heading === null && c.heading != null && !isNaN(c.heading) && c.speed > 0.6) applyHeading(c.heading);
  renderStatus();
}
function onGeoErr(err) {
  if (err.code === 1) setStatus('bad', '위치 권한이 꺼져 있어요', isIOS ? '설정 › 개인정보 보호 › 위치 서비스 › Safari 웹 사이트 › 앱을 사용하는 동안' : '브라우저 설정에서 이 사이트의 위치 권한을 허용해 주세요');
  else if (err.code === 3) setStatus('', '위치 찾는 중', '신호가 약해요. 하늘이 트인 곳으로 잠시 이동해 보세요');
  else setStatus('bad', '위치를 가져오지 못했어요', '잠시 후 다시 시도할게요');
}
function setStatus(kind, main, sub, right = '') {
  $('stDot').className = 'dot' + (kind ? ' ' + kind : '');
  $('stMain').textContent = main; $('stSub').textContent = sub; $('stHead').innerHTML = right;
}
function renderStatus() {
  if (!lastFix) return;
  const age = (Date.now() - lastFix.t) / 1000;
  const inside = boundsOf(man.bounds).contains([lastFix.lat, lastFix.lng]);
  const main = `오차 ±${Math.round(lastFix.acc)}m` + (lastFix.alt != null ? ` · 고도 ${Math.round(lastFix.alt)}m` : '');
  let sub = age < 10 ? '방금 갱신' : age < 60 ? `${Math.round(age)}초 전 위치` : `${Math.round(age / 60)}분 전 위치 — 화면이 꺼졌다 켜졌다면 곧 갱신돼요`;
  if (!inside) sub = '지도 범위 밖이에요 · ' + sub;
  const kind = age > 30 ? '' : lastFix.acc <= 30 ? 'ok' : '';
  const right = heading !== null ? `${Math.round(heading)}°<small>${dirName(heading)}</small>` : '';
  setStatus(kind, main, sub, right);
}
setInterval(() => { if (lastFix) renderStatus(); }, 5000);

function setFollow(on) {
  follow = on; $('bLocate').setAttribute('aria-pressed', String(on));
  if (on && lastFix) map.panTo([lastFix.lat, lastFix.lng]);
}
$('bLocate').onclick = () => {
  if (!lastFix) { toast('아직 위치를 찾는 중이에요.'); startGPS(); return; }
  if (!boundsOf(man.bounds).contains([lastFix.lat, lastFix.lng])) { toast('지금 위치는 지도 범위 밖이에요.'); return; }
  if (follow) { map.setView([lastFix.lat, lastFix.lng], Math.max(map.getZoom(), 16)); }
  setFollow(true);
};

/* pause GPS when hidden to save battery; resume when back */
document.addEventListener('visibilitychange', () => {
  if (!map) return;
  if (document.hidden) { stopGPS(); }
  else { startGPS(); if (wakeOn) requestWake(); }
});

/* ---------- compass ---------- */
let compassOn = false, rafPending = false;
function screenAngle() { return (screen.orientation && typeof screen.orientation.angle === 'number') ? screen.orientation.angle : (window.orientation || 0); }
function onOrient(e) {
  let h = null;
  if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading)) h = e.webkitCompassHeading;
  else if (e.absolute && typeof e.alpha === 'number') h = 360 - e.alpha;
  if (h === null) return;
  h = (h + screenAngle() + 360) % 360;
  heading = h;
  if (!rafPending) { rafPending = true; requestAnimationFrame(() => { rafPending = false; applyHeading(heading); }); }
}
function applyHeading(h) {
  const el = meMarker && meMarker.getElement(); if (!el) return;
  const cone = el.querySelector('.cone'); cone.classList.remove('hide');
  cone.style.transform = `rotate(${h}deg)`;
}
$('bCompass').onclick = async () => {
  if (compassOn) {
    compassOn = false; heading = null;
    window.removeEventListener('deviceorientation', onOrient); window.removeEventListener('deviceorientationabsolute', onOrient);
    const el = meMarker && meMarker.getElement(); if (el) el.querySelector('.cone').classList.add('hide');
    $('bCompass').setAttribute('aria-pressed', 'false'); renderStatus(); return;
  }
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r !== 'granted') { toast('방향 권한이 거부됐어요. 앱을 다시 열고 허용해 주세요.'); return; }
    }
    window.addEventListener('deviceorientationabsolute', onOrient);
    window.addEventListener('deviceorientation', onOrient);
    compassOn = true; $('bCompass').setAttribute('aria-pressed', 'true');
    toast('폰을 수평으로 들고 보세요. 방향이 이상하면 8자를 그리듯 흔들어 주세요.', 3600);
  } catch (e) { toast('이 기기에서는 방향을 쓸 수 없어요.'); }
};

/* ---------- keep screen on ---------- */
let wakeOn = false, wakeLock = null;
async function requestWake() {
  try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); return true; }
  catch (e) { return false; }
}
$('bWake').onclick = async () => {
  if (wakeOn) { wakeOn = false; if (wakeLock) wakeLock.release(); $('bWake').setAttribute('aria-pressed', 'false'); toast('화면 켜두기를 껐어요.'); return; }
  if (!('wakeLock' in navigator)) { toast('이 기기에서는 지원하지 않아요. 설정 › 디스플레이 › 자동 잠금 시간을 늘려주세요.', 4200); return; }
  const ok = await requestWake();
  if (!ok) { toast('화면 켜두기를 켜지 못했어요.'); return; }
  wakeOn = true; $('bWake').setAttribute('aria-pressed', 'true');
  toast('화면을 켜둬요. 배터리가 빨리 닳으니 필요할 때만 쓰세요.', 3400);
};

/* ---------- info sheet ---------- */
function openSheet() {
  $('shName').textContent = man.name;
  const imp = man.importedAt ? new Date(man.importedAt) : null;
  const rows = [
    ['지도 출처', man.source],
    ['불러온 날', imp ? `${imp.getFullYear()}.${imp.getMonth() + 1}.${imp.getDate()}` : '-'],
    ['안내지도 정확도', man.accuracy && man.accuracy.annae],
    ['약도 정확도', man.accuracy && man.accuracy.sanhaeng],
    ['저장 크기', man.bytes ? (man.bytes / 1048576).toFixed(1) + 'MB' : '-'],
    ['앱 버전', '3'],
    ['안내', man.notice]
  ];
  const dl = $('shDl'); dl.textContent = '';
  for (const [k, v] of rows) { const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v || '-'; dl.append(dt, dd); }
  $('shCoord').textContent = lastFix ? `위도 ${lastFix.lat.toFixed(5)}, 경도 ${lastFix.lng.toFixed(5)} (±${Math.round(lastFix.acc)}m)` : '아직 위치를 찾지 못했어요';
  $('sheet').classList.remove('hide');
  $('bClose').focus();
}
function closeSheet() { $('sheet').classList.add('hide'); }
$('bInfo').onclick = openSheet;
$('bClose').onclick = closeSheet;
$('sheet').addEventListener('click', e => { if (e.target === $('sheet')) closeSheet(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
$('bClear').onclick = async () => {
  if ($('bClear').dataset.armed !== '1') { $('bClear').dataset.armed = '1'; $('bClear').textContent = '한 번 더 누르면 지워요'; return; }
  await idbClear('tiles'); await idbClear('meta');
  try { localStorage.removeItem('hikemap.view'); } catch (e) {}
  location.reload();
};

/* ---------- demo position (#demo) for testing without GPS ---------- */
function startDemo() {
  const path = [[37.6489, 126.9634], [37.6512, 126.9655], [37.6532, 126.9690], [37.6551, 126.9727], [37.6570, 126.9762], [37.6581, 126.9776]];
  let i = 0;
  const tick = () => {
    const a = path[Math.floor(i) % path.length], b = path[(Math.floor(i) + 1) % path.length], f = i % 1;
    onFix({ coords: { latitude: a[0] + (b[0] - a[0]) * f, longitude: a[1] + (b[1] - a[1]) * f, accuracy: 8, altitude: 420 + 60 * i, altitudeAccuracy: 10, heading: null, speed: 1 }, timestamp: Date.now() });
    i = (i + 0.25) % (path.length - 1);
  };
  tick(); setInterval(tick, 2000);
}

/* ---------- boot ---------- */
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // a new version took over: reload once so the fresh files are used (skip while importing)
    if (!hadController || reloading || !$('prog').classList.contains('hide')) return;
    reloading = true; location.reload();
  });
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
idbGet('meta', 'manifest').then(m => {
  if (m && m.layers) { man = m; startMap(); }
  else showWelcome();
}).catch(err => { showWelcome(); showErr('저장소를 열 수 없어요: ' + err); });
}
