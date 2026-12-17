/* Дневник тренировок — Telegram Mini App (vanilla JS, без сборки).
 * Данные: локально (localStorage) + синхронизация с Google Sheets через Apps Script.
 */
(() => {
'use strict';

const tg = window.Telegram && window.Telegram.WebApp;
const inTG = !!(tg && tg.initData);
const ENT = ['exercises', 'programs', 'workouts', 'sets', 'steps', 'settings'];
const NUMF = { sets: ['order', 'setNo', 'weight', 'reps', 'done', 'rest'], workouts: ['durationMin', 'distanceKm', 'archiveNo'],
  steps: ['steps'], exercises: ['archived'], programs: ['archived'] };
const LS = { state: 'gym.state.v1', queue: 'gym.queue.v1', cfg: 'gym.cfg.v1' };
const DOW = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const ACTIVITIES = ['Ходьба', 'Бег', 'Велосипед', 'Плавание', 'Домашняя тренировка', 'Турник/брусья на улице', 'Растяжка/йога', 'Другое'];
const CATEGORIES = ['Тренажёр', 'Штанга', 'Гантели', 'Блок', 'Свой вес', 'Кардио', 'Другое'];
const MUSCLES = ['Грудь', 'Спина', 'Ноги', 'Плечи', 'Бицепс', 'Трицепс', 'Пресс', 'Шея', 'Кардио', 'Другое'];

// ------------------------------------------------------------------ утилиты
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = (p) => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = (n) => String(n).padStart(2, '0');
const dstr = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const today = () => dstr(new Date());
const parseD = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return dstr(d); };
const dowIdx = (s) => (parseD(s).getDay() + 6) % 7; // 0=Пн
const fmtDate = (s) => { if (!s) return ''; const d = parseD(s); return d.getDate() + ' ' + ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'][d.getMonth()] + (d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : '') + ', ' + DOW[dowIdx(s)].toLowerCase(); };
const num = (v) => { if (v === '' || v == null) return null; const n = Number(String(v).replace(',', '.').replace(/\s/g, '')); return isFinite(n) ? n : null; };
const fw = (w) => w == null ? '—' : String(Math.round(w * 100) / 100).replace('.', ',');
const fint = (n) => (n || 0).toLocaleString('ru-RU');
const haptic = (t = 'light') => { try { tg && tg.HapticFeedback && (t === 'success' || t === 'warning' || t === 'error' ? tg.HapticFeedback.notificationOccurred(t) : tg.HapticFeedback.impactOccurred(t)); } catch (e) {} };
function toast(msg, ms = 2000) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => t.hidden = true, ms); }
function confirmAsk(msg) { return new Promise(res => { if (tg && tg.showConfirm && inTG) tg.showConfirm(msg, ok => res(!!ok)); else res(window.confirm(msg)); }); }

// ------------------------------------------------------------------ состояние
let S = emptyState();
let queue = [];
let cfg = { apiUrl: '', apiKey: '' };
let sync = { status: 'local', busy: false, err: '' };
function emptyState() { const o = {}; ENT.forEach(e => o[e] = {}); return o; }

function loadLocal() {
  try { const s = JSON.parse(localStorage.getItem(LS.state) || 'null'); if (s) ENT.forEach(e => S[e] = s[e] || {}); } catch (e) {}
  try { queue = JSON.parse(localStorage.getItem(LS.queue) || '[]'); } catch (e) { queue = []; }
  try { cfg = Object.assign(cfg, JSON.parse(localStorage.getItem(LS.cfg) || '{}')); } catch (e) {}
}
let persistT;
function persist() { clearTimeout(persistT); persistT = setTimeout(() => {
  try { localStorage.setItem(LS.state, JSON.stringify(S)); localStorage.setItem(LS.queue, JSON.stringify(queue)); }
  catch (e) { toast('Не хватает места в локальном хранилище'); }
}, 150); }
function saveCfg() {
  localStorage.setItem(LS.cfg, JSON.stringify(cfg));
  if (inTG && tg.CloudStorage) { try { tg.CloudStorage.setItem('cfg', JSON.stringify({ apiUrl: cfg.apiUrl })); } catch (e) {} }
}
function loadCloudCfg() {
  return new Promise(res => {
    if (!(inTG && tg.CloudStorage && tg.isVersionAtLeast && tg.isVersionAtLeast('6.9'))) return res();
    try { tg.CloudStorage.getItem('cfg', (err, v) => { if (!err && v) { try { const c = JSON.parse(v); if (c.apiUrl && !cfg.apiUrl) { cfg.apiUrl = c.apiUrl; localStorage.setItem(LS.cfg, JSON.stringify(cfg)); } } catch (e) {} } res(); }); }
    catch (e) { res(); }
  });
}

function normRow(entity, r) {
  (NUMF[entity] || []).forEach(f => { r[f] = num(r[f]); });
  if (entity === 'programs' && typeof r.items === 'string') { try { r.items = JSON.parse(r.items); } catch (e) { r.items = []; } }
  return r;
}

/** Изменение данных: локально + в очередь на синхронизацию. */
function put(entity, rows) {
  rows = Array.isArray(rows) ? rows : [rows];
  const now = new Date().toISOString();
  rows.forEach(r => { r.updatedAt = now; S[entity][r.id] = r; });
  queue.push({ op: 'upsert', entity, rows: rows.map(r => Object.assign({}, r)) });
  persist(); scheduleSync();
}
function del(entity, ids) {
  ids = Array.isArray(ids) ? ids : [ids];
  if (!ids.length) return;
  ids.forEach(id => delete S[entity][id]);
  queue.push({ op: 'delete', entity, ids });
  persist(); scheduleSync();
}
const setting = (k, def) => (S.settings[k] && S.settings[k].value !== '' && S.settings[k].value != null) ? S.settings[k].value : def;
const setSetting = (k, v) => put('settings', { id: k, value: String(v) });

// ------------------------------------------------------------------ синхронизация
async function api(action, payload = {}, opts = {}) {
  if (!cfg.apiUrl) throw new Error('Не указан адрес бэкенда');
  const body = Object.assign({ action }, payload);
  if (inTG) body.initData = tg.initData;
  if (cfg.apiKey) body.key = cfg.apiKey;
  const r = await fetch(cfg.apiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow', keepalive: !!opts.keepalive });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || 'Ошибка сервера');
  return j;
}
let syncT;
function scheduleSync(ms = 1200) { clearTimeout(syncT); if (cfg.apiUrl) syncT = setTimeout(flush, ms); }
async function flush() {
  if (!cfg.apiUrl || sync.busy || !queue.length) { updateSyncLabel(); return; }
  sync.busy = true; updateSyncLabel();
  const ops = queue.slice(0, 40);
  try {
    await api('batch', { ops });
    queue = queue.slice(ops.length); persist();
    sync.status = 'ok'; sync.err = '';
  } catch (e) { sync.status = 'error'; sync.err = e.message; }
  sync.busy = false; updateSyncLabel();
  if (queue.length && sync.status === 'ok') flush();
  else if (sync.status === 'error') scheduleSync(15000);
}
async function pull(silent) {
  if (!cfg.apiUrl) return;
  sync.busy = true; updateSyncLabel();
  try {
    if (queue.length) { sync.busy = false; await flush(); sync.busy = true; if (queue.length) throw new Error(sync.err || 'не удалось отправить изменения'); }
    const j = await api('getAll');
    const ns = emptyState();
    ENT.forEach(e => (j.data[e] || []).forEach(r => { ns[e][r.id] = normRow(e, r); }));
    S = ns; persist();
    sync.status = 'ok'; sync.err = '';
    if (!silent) toast('Данные загружены из Google-таблицы');
  } catch (e) { sync.status = 'error'; sync.err = e.message; if (!silent) toast('Ошибка синхронизации: ' + e.message, 3500); }
  sync.busy = false; updateSyncLabel(); render();
}
function updateSyncLabel() {
  const el = $('#syncLabel'); if (!el) return;
  let t = '💾 локально';
  if (cfg.apiUrl) t = sync.busy ? '⏳ синхр.' : sync.status === 'error' ? '⚠️ нет связи' : queue.length ? '⏳ ' + queue.length : '☁️ ок';
  el.textContent = t; el.title = sync.err || '';
}

// ------------------------------------------------------------------ выборки
const exName = (id) => (S.exercises[id] && S.exercises[id].name) || '(удалено)';
const workoutSets = (wid) => Object.values(S.sets).filter(s => s.workoutId === wid).sort((a, b) => (a.order - b.order) || (a.setNo - b.setNo));
const sortKey = (w) => w.date ? '1' + w.date + (w.startedAt || '') : '0' + String(w.archiveNo || 0).padStart(5, '0');
const doneWorkouts = () => Object.values(S.workouts).filter(w => w.status !== 'active').sort((a, b) => sortKey(b) < sortKey(a) ? -1 : 1);
const datedWorkouts = () => Object.values(S.workouts).filter(w => w.date && w.status !== 'active');
const activeWorkout = () => Object.values(S.workouts).find(w => w.status === 'active');
function groupSets(sets) {
  const g = []; const m = {};
  sets.forEach(s => { const k = s.order + '|' + s.exerciseId; if (!m[k]) { m[k] = { order: s.order, exerciseId: s.exerciseId, sets: [] }; g.push(m[k]); } m[k].sets.push(s); });
  return g.sort((a, b) => a.order - b.order);
}
function summarizeSets(sets) {
  const done = sets.filter(s => s.done !== 0);
  const arr = done.length ? done : sets;
  if (!arr.length) return '';
  const ws = arr.map(s => s.weight).filter(w => w != null);
  const reps = arr.map(s => s.reps == null ? 'max' : s.reps);
  const sameR = reps.every(r => r === reps[0]);
  const wTxt = ws.length ? (Math.min(...ws) === Math.max(...ws) ? fw(ws[0]) : fw(Math.min(...ws)) + '–' + fw(Math.max(...ws))) + ' кг' : '';
  return (sameR ? arr.length + '×' + reps[0] : reps.join('/')) + (wTxt ? ' · ' + wTxt : '');
}
/** История выполнения упражнения: [{w, sets}] от новых к старым. */
function exerciseHistory(exId, excludeWid) {
  const bySet = {};
  Object.values(S.sets).forEach(s => { if (s.exerciseId === exId && s.workoutId !== excludeWid) (bySet[s.workoutId] = bySet[s.workoutId] || []).push(s); });
  return Object.keys(bySet).map(wid => ({ w: S.workouts[wid], sets: bySet[wid].sort((a, b) => a.setNo - b.setNo) }))
    .filter(x => x.w && x.w.status !== 'active').sort((a, b) => sortKey(b.w) < sortKey(a.w) ? -1 : 1);
}
const lastWeight = (exId) => { for (const h of exerciseHistory(exId)) { const ws = h.sets.map(s => s.weight).filter(w => w != null); if (ws.length) return Math.max(...ws); } return null; };
const gymDays = () => String(setting('gymDays', '1,3,5')).split(',').filter(Boolean).map(Number); // 1=Пн..7=Вс
function dayInfo(ds) {
  const ws = datedWorkouts().filter(w => w.date === ds);
  return { gym: ws.some(w => w.kind === 'gym'), outside: ws.some(w => w.kind === 'outside'), ws, steps: S.steps[ds] ? S.steps[ds].steps : null,
    planned: gymDays().includes(dowIdx(ds) + 1) };
}
function nextArchive() {
  const arch = Object.values(S.workouts).filter(w => w.archiveNo && !w.date).sort((a, b) => a.archiveNo - b.archiveNo);
  if (!arch.length) return null;
  const ptr = Number(setting('archivePointer', 0));
  return arch.find(w => w.archiveNo > ptr) || arch[0];
}

// ------------------------------------------------------------------ навигация
let stack = [{ v: 'home' }];
const cur = () => stack[stack.length - 1];
function go(v, p = {}) { stack.push(Object.assign({ v }, p)); render(); window.scrollTo(0, 0); }
function back() { if (stack.length > 1) { stack.pop(); render(); } }
function tab(v) { stack = [{ v }]; render(); window.scrollTo(0, 0); }
function setTitle(t, right = '') {
  $('#topbar').innerHTML = (stack.length > 1 && !inTG ? '<button class="icon" data-act="back">‹</button>' : '') +
    '<h1>' + esc(t) + '</h1><span class="sync" id="syncLabel" data-act="syncNow"></span>' + right;
  updateSyncLabel();
}

// ------------------------------------------------------------------ экраны
const V = {};

V.home = () => {
  setTitle('Тренировки', '<button class="icon" data-act="go" data-v="settings">⚙️</button>');
  const t = today(), aw = activeWorkout(), di = dayInfo(t);
  const goal = Number(setting('weeklyGoal', 3)), stepGoal = Number(setting('stepGoal', 8000));
  const monday = addDays(t, -dowIdx(t));
  let weekGym = 0, weekHtml = '';
  for (let i = 0; i < 7; i++) {
    const ds = addDays(monday, i), d = dayInfo(ds);
    if (d.gym) weekGym++;
    weekHtml += `<div data-act="day" data-d="${ds}"><i class="${d.gym ? 'gym' : d.outside ? 'outside' : d.planned ? 'planned' : ''} ${ds === t ? 'today' : ''}"></i>${DOW[i]}</div>`;
  }
  const na = nextArchive();
  const steps = di.steps || 0;
  let h = '';
  if (aw) h += `<div class="card" data-act="go" data-v="workout" data-id="${aw.id}" style="cursor:pointer"><div class="row"><span class="badge active">идёт</span><b class="grow">${esc(aw.title || 'Тренировка')}</b><span class="chev">›</span></div><div class="hint mt">Начата ${aw.startedAt ? new Date(aw.startedAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : ''} — нажмите, чтобы продолжить</div></div>`;
  h += `<div class="card"><div class="row between"><h2 style="margin:0">Неделя</h2><span class="hint">в зале ${weekGym} из ${goal}</span></div>
    <div class="progress mt"><div style="width:${Math.min(100, weekGym / goal * 100)}%"></div></div><div class="week">${weekHtml}</div>
    <div class="hint mt">${di.gym ? '✅ Сегодня тренировка в зале уже есть' : di.planned ? '📌 Сегодня по графику — зал' : 'Сегодня по графику отдых'}</div></div>`;
  h += `<div class="card" data-act="tab" data-v="steps" style="cursor:pointer"><div class="row between"><h2 style="margin:0">👣 Шаги сегодня</h2><span class="hint">цель ${fint(stepGoal)}</span></div>
    <div class="big">${fint(steps)}</div><div class="progress"><div style="width:${Math.min(100, steps / stepGoal * 100)}%"></div></div></div>`;
  if (!aw) {
    h += `<div class="card"><h2>Начать</h2><div class="btns">
      <button class="btn" data-act="startMenu">🏋️ В зале</button>
      <button class="btn outside" data-act="startOutside">🌳 Вне зала</button></div>`;
    if (na) h += `<button class="btn sec mt" data-act="startFrom" data-id="${na.id}">По плану тренера: ${esc(na.title)}</button>`;
    h += `</div>`;
  }
  const recent = doneWorkouts().filter(w => w.date).slice(0, 5);
  h += `<div class="section-title">Последние тренировки</div>`;
  h += recent.length ? `<div class="list">${recent.map(workoutItem).join('')}</div>` : `<div class="empty">Пока нет тренировок с датой.${Object.keys(S.exercises).length ? '' : '<br><br><button class="btn small" data-act="importArchive">Загрузить архив тренера</button>'}</div>`;
  return h;
};

function workoutItem(w) {
  const sets = workoutSets(w.id); const ex = new Set(sets.map(s => s.exerciseId)).size;
  const sub = w.kind === 'outside' ? [w.activity, w.durationMin ? w.durationMin + ' мин' : '', w.distanceKm ? fw(w.distanceKm) + ' км' : ''].filter(Boolean).join(' · ')
    : ex + ' упр. · ' + sets.length + ' подх.';
  return `<div class="item" data-act="go" data-v="workoutView" data-id="${w.id}"><div class="grow"><div class="t">${esc(w.title || (w.kind === 'outside' ? w.activity : 'Тренировка'))}</div>
    <div class="s">${w.date ? fmtDate(w.date) + ' · ' : ''}${esc(sub)}</div></div><span class="badge ${w.kind}">${w.kind === 'gym' ? 'зал' : 'вне зала'}</span><span class="chev">›</span></div>`;
}

// ---- старт тренировки
function startMenu() {
  const progs = Object.values(S.programs).filter(p => !p.archived);
  const last = doneWorkouts().find(w => w.kind === 'gym');
  const na = nextArchive();
  modal(`<h2>Тренировка в зале</h2>
    <div class="list">
      <div class="item" data-act="startEmpty"><div class="grow"><div class="t">➕ Пустая тренировка</div><div class="s">добавляйте упражнения по ходу</div></div></div>
      ${last ? `<div class="item" data-act="startFrom" data-id="${last.id}"><div class="grow"><div class="t">🔁 Повторить последнюю</div><div class="s">${esc(last.title || '')} ${last.date ? '· ' + fmtDate(last.date) : ''}</div></div></div>` : ''}
      ${na ? `<div class="item" data-act="startFrom" data-id="${na.id}"><div class="grow"><div class="t">📒 Следующая по плану тренера</div><div class="s">${esc(na.title)}</div></div></div>` : ''}
    </div>
    <div class="section-title">Из программы</div>
    ${progs.length ? `<div class="list">${progs.map(p => `<div class="item" data-act="startProgram" data-id="${p.id}"><div class="grow"><div class="t">${esc(p.name)}</div><div class="s">${(p.items || []).length} упр.</div></div></div>`).join('')}</div>` : '<div class="hint">Программ пока нет — создайте во вкладке «Программы».</div>'}`);
}
function newWorkout(fields) {
  const w = Object.assign({ id: uid('w'), date: today(), kind: 'gym', status: 'active', startedAt: new Date().toISOString(), title: 'Тренировка' }, fields);
  put('workouts', w); return w;
}
/** Подходы элемента программы: [{reps, weight}] — из детальной росписи или из «N × повт × вес». */
function progItemSets(it) {
  if (Array.isArray(it.detail) && it.detail.length) return it.detail;
  const n = Math.max(1, Number(it.sets) || 3);
  return Array.from({ length: n }, () => ({ reps: it.reps, weight: it.weight, rest: it.rest }));
}
function startEmpty() { const w = newWorkout({}); closeModal(); go('workout', { id: w.id }); }
function startProgram(pid) {
  const p = S.programs[pid]; const w = newWorkout({ title: p.name, programId: pid });
  const rows = [];
  (p.items || []).forEach((it, i) => {
    const lw = lastWeight(it.exerciseId);
    const plan = progItemSets(it);
    plan.forEach((d, k) => {
      const tw = num(d.weight);
      rows.push({ id: uid('s'), workoutId: w.id, exerciseId: it.exerciseId, order: i + 1, setNo: k + 1, weight: tw != null ? tw : lw, reps: num(d.reps), rest: num(d.rest), done: 0, note: k === 0 ? (it.note || '') : '' });
    });
  });
  if (rows.length) put('sets', rows);
  closeModal(); go('workout', { id: w.id });
}
function startFrom(srcId) {
  const src = S.workouts[srcId];
  const w = newWorkout({ title: src.title || 'Тренировка', programId: src.programId || '' });
  const rows = workoutSets(srcId).map(s => ({ id: uid('s'), workoutId: w.id, exerciseId: s.exerciseId, order: s.order, setNo: s.setNo, weight: s.weight, reps: s.reps, rest: s.rest ?? null, done: 0, note: s.note || '' }));
  if (rows.length) put('sets', rows);
  if (src.archiveNo && !src.date) { setSetting('archivePointer', src.archiveNo); w.notes = 'По плану тренера: ' + src.title; put('workouts', w); }
  closeModal(); go('workout', { id: w.id });
}
function startOutside(date) {
  const w = newWorkout({ kind: 'outside', activity: 'Ходьба', title: '', date: date || today() });
  closeModal(); go('workout', { id: w.id });
}

// ---- экран тренировки (редактирование)
V.workout = (p) => {
  const w = S.workouts[p.id];
  if (!w) { stack.pop(); return V[cur().v](cur()); }
  setTitle(w.status === 'active' ? 'Идёт тренировка' : 'Редактирование');
  const groups = groupSets(workoutSets(w.id));
  let h = `<div class="card">
    ${w.kind === 'outside' ? `<label class="f"><span>Активность</span><select class="i" data-wf="activity">${ACTIVITIES.map(a => `<option ${a === w.activity ? 'selected' : ''}>${a}</option>`).join('')}</select></label>` : ''}
    <label class="f"><span>Название</span><input class="i" data-wf="title" value="${esc(w.title)}" placeholder="${w.kind === 'outside' ? 'необязательно' : 'Тренировка'}"></label>
    <div class="row"><label class="f grow"><span>Дата</span><input class="i" type="date" data-wf="date" value="${esc(w.date)}"></label>
      <label class="f" style="width:90px"><span>Минут</span><input class="i" inputmode="numeric" data-wf="durationMin" value="${w.durationMin ?? ''}" placeholder="${w.startedAt && w.status === 'active' ? Math.round((Date.now() - new Date(w.startedAt)) / 60000) : ''}"></label>
      ${w.kind === 'outside' ? `<label class="f" style="width:80px"><span>Км</span><input class="i" inputmode="decimal" data-wf="distanceKm" value="${w.distanceKm ?? ''}"></label>` : ''}</div>
  </div>`;
  groups.forEach(g => {
    const hist = exerciseHistory(g.exerciseId, w.id)[0];
    const raw = g.sets.find(s => s.note);
    h += `<div class="ex"><div class="ex-head"><div class="name" data-act="go" data-v="exercise" data-id="${g.exerciseId}">${esc(exName(g.exerciseId))}</div>
      ${w.status === 'active' ? `<span class="rest-chip" data-restk="${esc(restKey(w.id, g.exerciseId))}" data-started="${g.sets.some(s => s.done) && g.sets.some(s => !s.done) ? 1 : 0}"></span>
      <button class="x" data-act="replaceEx" data-wid="${w.id}" data-order="${g.order}" data-ex="${g.exerciseId}" title="Заменить упражнение">⇄</button>` : ''}
      <button class="x" data-act="moveEx" data-wid="${w.id}" data-order="${g.order}" data-dir="-1">↑</button>
      <button class="x" data-act="removeEx" data-wid="${w.id}" data-order="${g.order}" data-ex="${g.exerciseId}">✕</button></div>
      ${hist ? `<div class="ex-prev">Прошлый раз${hist.w.date ? ' (' + fmtDate(hist.w.date) + ')' : ''}: ${esc(summarizeSets(hist.sets))}</div>` : '<div class="ex-prev">Впервые</div>'}
      ${raw ? `<div class="note-raw">${esc(raw.note)}</div>` : ''}
      <table class="sets"><tr><th></th><th>Вес, кг</th><th>Повт.</th><th class="rc">Отдых, с</th><th></th><th></th></tr>
      ${g.sets.map((s, i) => `<tr class="${s.done ? 'done' : ''}"><td class="n">${i + 1}</td>
        <td><input inputmode="decimal" data-sf="weight" data-id="${s.id}" value="${s.weight == null ? '' : fw(s.weight)}" placeholder="—"></td>
        <td><input inputmode="numeric" data-sf="reps" data-id="${s.id}" value="${s.reps ?? ''}" placeholder="max"></td>
        <td class="rc"><input inputmode="numeric" data-sf="rest" data-id="${s.id}" value="${s.rest ?? ''}" placeholder="${esc(setting('restSec', 90))}"></td>
        <td><button class="chk" data-act="toggleSet" data-id="${s.id}">✓</button></td>
        <td><button class="x" data-act="delSet" data-id="${s.id}">✕</button></td></tr>`).join('')}
      </table><button class="link" data-act="addSet" data-wid="${w.id}" data-order="${g.order}" data-ex="${g.exerciseId}">+ подход</button></div>`;
  });
  h += `<button class="btn sec mt" data-act="pickExercise" data-wid="${w.id}">+ Добавить упражнение</button>
    <label class="f mt"><span>Заметки</span><textarea class="i" data-wf="notes" placeholder="самочувствие, что поменять в следующий раз">${esc(w.notes)}</textarea></label>`;
  h += w.status === 'active' ? `<button class="btn mt" data-act="finishWorkout" data-id="${w.id}">Завершить тренировку</button>`
    : `<button class="btn mt" data-act="back">Готово</button>`;
  h += `<button class="btn danger mt" data-act="deleteWorkout" data-id="${w.id}">Удалить тренировку</button>`;
  return h;
};

V.workoutView = (p) => {
  const w = S.workouts[p.id];
  if (!w) { stack.pop(); return V[cur().v](cur()); }
  setTitle(w.title || (w.kind === 'outside' ? w.activity : 'Тренировка'));
  const groups = groupSets(workoutSets(w.id));
  let vol = 0; workoutSets(w.id).forEach(s => { if (s.weight && s.reps) vol += s.weight * s.reps; });
  let h = `<div class="card"><div class="row wrap"><span class="badge ${w.kind}">${w.kind === 'gym' ? 'зал' : 'вне зала'}</span>
    <span class="hint">${w.date ? fmtDate(w.date) : 'архив тренера, без даты'}</span></div>
    <div class="stats mt"><div class="stat"><b>${groups.length || '—'}</b><span>упражнений</span></div>
    <div class="stat"><b>${w.durationMin || (w.kind === 'outside' && w.distanceKm ? fw(w.distanceKm) : '—')}</b><span>${w.durationMin ? 'минут' : w.kind === 'outside' && w.distanceKm ? 'км' : 'минут'}</span></div>
    <div class="stat"><b>${vol ? fint(Math.round(vol)) : '—'}</b><span>тоннаж, кг</span></div></div>
    ${w.activity && w.kind === 'outside' ? `<div class="mt">${esc(w.activity)}${w.distanceKm ? ' · ' + fw(w.distanceKm) + ' км' : ''}</div>` : ''}
    ${w.notes ? `<div class="hint mt">${esc(w.notes)}</div>` : ''}</div>`;
  if (groups.length) h += `<div class="list">${groups.map(g => {
    const raw = g.sets.find(s => s.note);
    return `<div class="item" data-act="go" data-v="exercise" data-id="${g.exerciseId}"><div class="grow"><div class="t">${esc(exName(g.exerciseId))}</div>
    <div class="s">${esc(summarizeSets(g.sets))}</div>${raw ? `<div class="note-raw">${esc(raw.note)}</div>` : ''}</div></div>`; }).join('')}</div>`;
  h += `<div class="btns mt"><button class="btn" data-act="startFrom" data-id="${w.id}">🔁 Повторить</button>
    <button class="btn sec" data-act="go" data-v="workout" data-id="${w.id}">✏️ Изменить</button></div>`;
  if (w.kind === 'gym' && groups.length) h += `<button class="btn sec mt" data-act="toProgram" data-id="${w.id}">📋 Сохранить как программу</button>`;
  return h;
};

// ---- выбор упражнения
function pickExercise(onPick, title = 'Добавить упражнение') {
  pickExercise.cb = onPick;
  modal(`<h2>${esc(title)}</h2><input class="i search" id="exSearch" placeholder="Поиск: название или сокращение (вб, гб, арм…)" autocomplete="off">
    <div id="exList"></div><button class="btn sec mt" data-act="newExerciseFromPicker">+ Новое упражнение</button>`);
  const inp = $('#exSearch'); const draw = () => { $('#exList').innerHTML = exerciseListHtml(inp.value, 'pickEx'); };
  inp.addEventListener('input', draw); draw();
}
function exerciseListHtml(q, act) {
  q = (q || '').toLowerCase().replace(/ё/g, 'е').trim();
  const all = Object.values(S.exercises).filter(e => !e.archived && (!q || (e.name + ' ' + (e.aliases || '') + ' ' + e.muscle).toLowerCase().replace(/ё/g, 'е').includes(q)));
  if (!all.length) return '<div class="empty">Ничего не найдено</div>';
  const byM = {}; all.forEach(e => (byM[e.muscle || 'Другое'] = byM[e.muscle || 'Другое'] || []).push(e));
  return Object.keys(byM).sort((a, b) => MUSCLES.indexOf(a) - MUSCLES.indexOf(b)).map(m => `<div class="section-title">${esc(m)}</div><div class="list">${
    byM[m].sort((a, b) => a.name.localeCompare(b.name, 'ru')).map(e => `<div class="item" data-act="${act}" data-id="${e.id}"><div class="grow"><div class="t">${esc(e.name)}</div>
    <div class="s">${esc(e.category || '')}${e.aliases ? ' · ' + esc(e.aliases) : ''}</div></div><span class="chev">›</span></div>`).join('')}</div>`).join('');
}

// ---- программы
V.programs = () => {
  setTitle('Программы');
  const ps = Object.values(S.programs).filter(p => !p.archived).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  let h = `<button class="btn mt" data-act="newProgram">+ Новая программа</button>`;
  h += ps.length ? `<div class="list">${ps.map(p => `<div class="item" data-act="go" data-v="program" data-id="${p.id}"><div class="grow"><div class="t">${esc(p.name)}</div>
    <div class="s">${(p.items || []).map(i => esc(exName(i.exerciseId))).join(', ')}</div></div><span class="chev">›</span></div>`).join('')}</div>`
    : `<div class="empty">Программ пока нет.<br>Создайте новую или откройте тренировку из архива тренера и нажмите «Сохранить как программу».</div>`;
  const arch = Object.values(S.workouts).filter(w => w.archiveNo && !w.date).sort((a, b) => a.archiveNo - b.archiveNo);
  if (arch.length) {
    h += `<div class="section-title">Архив тренера (${arch.length} тренировок)</div>`;
    const ptr = Number(setting('archivePointer', 0));
    const phases = {}; arch.forEach(w => { const ph = (w.title || '').split(' · ')[0]; (phases[ph] = phases[ph] || []).push(w); });
    h += Object.keys(phases).map(ph => `<details class="card"${phases[ph].some(w => w.archiveNo === ptr + 1) ? ' open' : ''}><summary><b>${esc(ph)}</b> <span class="hint">· ${phases[ph].length}</span></summary>
      <div class="list">${phases[ph].map(w => `<div class="item" data-act="go" data-v="workoutView" data-id="${w.id}"><div class="grow"><div class="t">${w.archiveNo <= ptr ? '✅ ' : ''}${esc((w.title || '').split(' · ')[1] || w.title)}</div>
      <div class="s">${groupSets(workoutSets(w.id)).map(g => esc(exName(g.exerciseId))).join(', ')}</div></div></div>`).join('')}</div></details>`).join('');
  }
  return h;
};
V.program = (p) => {
  const pr = S.programs[p.id];
  if (!pr) { stack.pop(); return V[cur().v](cur()); }
  setTitle(pr.name || 'Программа');
  const items = pr.items || [];
  let h = `<div class="card"><label class="f"><span>Название</span><input class="i" data-pf="name" value="${esc(pr.name)}"></label>
    <label class="f"><span>Заметки</span><textarea class="i" data-pf="notes">${esc(pr.notes)}</textarea></label></div>`;
  h += items.map((it, i) => `<div class="ex"><div class="ex-head"><div class="name" data-act="go" data-v="exercise" data-id="${it.exerciseId}">${i + 1}. ${esc(exName(it.exerciseId))}</div>
    <button class="x" data-act="progMove" data-i="${i}" data-dir="-1">↑</button><button class="x" data-act="progMove" data-i="${i}" data-dir="1">↓</button>
    <button class="x" data-act="progDel" data-i="${i}">✕</button></div>
    ${Array.isArray(it.detail) && it.detail.length ? `
    <table class="sets"><tr><th></th><th>Вес, кг</th><th>Повт.</th><th class="rc">Отдых, с</th><th></th></tr>
    ${it.detail.map((d, j) => `<tr><td class="n">${j + 1}</td>
      <td><input inputmode="decimal" data-pd="${i}" data-j="${j}" data-k="weight" value="${esc(d.weight)}" placeholder="авто"></td>
      <td><input data-pd="${i}" data-j="${j}" data-k="reps" value="${esc(d.reps)}" placeholder="max"></td>
      <td class="rc"><input inputmode="numeric" data-pd="${i}" data-j="${j}" data-k="rest" value="${esc(d.rest)}" placeholder="${esc(setting('restSec', 90))}"></td>
      <td><button class="x" data-act="progSetDel" data-i="${i}" data-j="${j}">✕</button></td></tr>`).join('')}</table>
    <div class="row between"><button class="link" data-act="progSetAdd" data-i="${i}">+ подход</button>
      <button class="link" data-act="progDetail" data-i="${i}" data-on="0">Одинаково для всех подходов</button></div>`
    : `<div class="row"><label class="f"><span>Подходы</span><input class="i" inputmode="numeric" data-pi="${i}" data-k="sets" value="${esc(it.sets)}"></label>
    <label class="f"><span>Повторы</span><input class="i" data-pi="${i}" data-k="reps" value="${esc(it.reps)}"></label>
    <label class="f"><span>Вес, кг</span><input class="i" inputmode="decimal" data-pi="${i}" data-k="weight" value="${esc(it.weight)}" placeholder="авто"></label>
    <label class="f"><span>Отдых, с</span><input class="i" inputmode="numeric" data-pi="${i}" data-k="rest" value="${esc(it.rest)}" placeholder="${esc(setting('restSec', 90))}"></label></div>
    <button class="link" data-act="progDetail" data-i="${i}" data-on="1">📝 Расписать каждый подход</button>`}
    <input class="i mt" data-pi="${i}" data-k="note" value="${esc(it.note)}" placeholder="заметка (настройки тренажёра, темп…)"></div>`).join('');
  if (items.length) h += `<div class="hint">Пустой вес = подставится последний рабочий вес из истории. Отдых — пауза <b>после</b> подхода; пусто = общий таймер из настроек, 0 = без паузы (дропсет). Для кластера: короткий отдых внутри (10–20 с) и длинный после последнего мини-подхода.</div>`;
  h += `<button class="btn sec mt" data-act="progAdd">+ Упражнение</button>
    <button class="btn mt" data-act="startProgram" data-id="${pr.id}">▶️ Начать по программе</button>
    <button class="btn danger mt" data-act="delProgram" data-id="${pr.id}">Удалить программу</button>`;
  return h;
};

// ---- упражнения
V.exercises = (p) => {
  setTitle('Упражнения');
  const h = `<input class="i search" id="exSearchMain" placeholder="Поиск" value="${esc(p.q || '')}" autocomplete="off">
    <button class="btn sec" data-act="newExercise">+ Новое упражнение</button><div id="exMain">${exerciseListHtml(p.q, 'openEx')}</div>`;
  setTimeout(() => { const i = $('#exSearchMain'); if (i) i.addEventListener('input', () => { p.q = i.value; $('#exMain').innerHTML = exerciseListHtml(i.value, 'openEx'); }); });
  return h;
};
V.exercise = (p) => {
  const e = S.exercises[p.id];
  if (!e) { stack.pop(); return V[cur().v](cur()); }
  setTitle(e.name);
  const hist = exerciseHistory(e.id);
  const points = hist.slice().reverse().map(x => { const ws = x.sets.filter(s => s.done !== 0).map(s => s.weight).filter(w => w != null); return ws.length ? { y: Math.max(...ws), w: x.w } : null; }).filter(Boolean);
  let best = null, e1rm = 0;
  hist.forEach(x => x.sets.forEach(s => { if (s.weight != null && s.done !== 0) { if (best == null || s.weight > best) best = s.weight; if (s.reps) e1rm = Math.max(e1rm, s.weight * (1 + s.reps / 30)); } }));
  let h = `<div class="card"><div class="stats"><div class="stat"><b>${fw(best)}</b><span>макс. вес</span></div>
    <div class="stat"><b>${e1rm ? fw(Math.round(e1rm * 2) / 2) : '—'}</b><span>~1ПМ (Эпли)</span></div><div class="stat"><b>${hist.length}</b><span>тренировок</span></div></div>
    ${points.length > 1 ? lineChart(points.map(p => p.y), points.map(p => p.w.date ? p.w.date.slice(5).split('-').reverse().join('.') : '#' + p.w.archiveNo)) : ''}
    <div class="hint">График: максимальный рабочий вес по тренировкам (сначала архив тренера, затем по датам).</div></div>`;
  h += `<div class="card"><label class="f"><span>Название</span><input class="i" data-ef="name" value="${esc(e.name)}"></label>
    <div class="row"><label class="f grow"><span>Тип</span><select class="i" data-ef="category">${CATEGORIES.map(c => `<option ${c === e.category ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    <label class="f grow"><span>Группа мышц</span><select class="i" data-ef="muscle">${MUSCLES.map(c => `<option ${c === e.muscle ? 'selected' : ''}>${c}</option>`).join('')}</select></label></div>
    <label class="f"><span>Сокращения (для поиска)</span><input class="i" data-ef="aliases" value="${esc(e.aliases)}"></label>
    <label class="f"><span>Заметки: настройки тренажёра, техника</span><textarea class="i" data-ef="notes" placeholder="напр. сиденье 4, спинка 2">${esc(e.notes)}</textarea></label></div>`;
  h += `<div class="section-title">История</div>`;
  h += hist.length ? `<div class="list">${hist.slice(0, 30).map(x => `<div class="item" data-act="go" data-v="workoutView" data-id="${x.w.id}"><div class="grow">
    <div class="t">${esc(summarizeSets(x.sets))}</div><div class="s">${x.w.date ? fmtDate(x.w.date) : esc(x.w.title)}</div></div></div>`).join('')}</div>` : '<div class="empty">Ещё не выполнялось</div>';
  h += `<button class="btn danger mt" data-act="archiveEx" data-id="${e.id}">Скрыть упражнение</button>`;
  return h;
};

function lineChart(ys, labels) {
  const W = 320, H = 130, P = 22; const n = ys.length;
  const min = Math.min(...ys), max = Math.max(...ys), span = (max - min) || 1;
  const x = (i) => P + (W - P - 6) * (n === 1 ? 0.5 : i / (n - 1));
  const y = (v) => H - 18 - (H - 30) * (v - min) / span;
  const pts = ys.map((v, i) => x(i).toFixed(1) + ',' + y(v).toFixed(1)).join(' ');
  const step = Math.max(1, Math.ceil(n / 5));
  return `<svg class="chart mt" viewBox="0 0 ${W} ${H}">
    <text x="0" y="${y(max) + 3}">${fw(max)}</text><text x="0" y="${y(min) + 3}">${fw(min)}</text>
    <polyline fill="none" stroke="var(--accent)" stroke-width="2" points="${pts}"/>
    ${ys.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="2.5" fill="var(--link)"/>`).join('')}
    ${labels.map((l, i) => i % step === 0 || i === n - 1 ? `<text x="${x(i)}" y="${H - 3}" text-anchor="middle">${esc(l)}</text>` : '').join('')}</svg>`;
}
function barChart(vals, labels, goal) {
  const W = 320, H = 140, n = vals.length, max = Math.max(goal || 0, ...vals, 1);
  const bw = (W - 4) / n;
  const y = (v) => H - 16 - (H - 26) * v / max;
  return `<svg class="chart mt" viewBox="0 0 ${W} ${H}">
    ${goal ? `<line x1="0" x2="${W}" y1="${y(goal)}" y2="${y(goal)}" stroke="var(--hint)" stroke-dasharray="4 3"/>` : ''}
    ${vals.map((v, i) => `<rect x="${2 + i * bw + 1}" y="${y(v)}" width="${bw - 2}" height="${H - 16 - y(v)}" rx="2" fill="${goal && v >= goal ? 'var(--ok)' : 'var(--accent)'}"/>`).join('')}
    ${labels.map((l, i) => i % 5 === 0 || i === n - 1 ? `<text x="${2 + i * bw + bw / 2}" y="${H - 3}" text-anchor="middle">${esc(l)}</text>` : '').join('')}</svg>`;
}

// ---- календарь
V.calendar = (p) => {
  setTitle('Календарь');
  const base = p.month ? parseD(p.month + '-01') : new Date(); base.setDate(1);
  const ym = base.getFullYear() + '-' + pad(base.getMonth() + 1);
  const t = today();
  const start = addDays(dstr(base), -dowIdx(dstr(base)));
  let cells = DOW.map(d => `<div class="dow">${d}</div>`).join('');
  let mGym = 0, mOut = 0, mSteps = 0, mStepDays = 0, mPlanned = 0;
  const first = datedWorkouts().reduce((m, w) => (!m || w.date < m) ? w.date : m, '') || t; // пропуски считаем с первой тренировки
  for (let i = 0; i < 42; i++) {
    const ds = addDays(start, i); const inM = ds.slice(0, 7) === ym; const d = dayInfo(ds);
    if (i >= 35 && !inM) break;
    if (inM) { if (d.gym) mGym++; if (d.outside) mOut++; if (d.steps) { mSteps += d.steps; mStepDays++; } if (d.planned && ds <= t && ds >= first) mPlanned++; }
    const cls = ['d', inM ? '' : 'other', ds === t ? 'today' : '', d.gym ? 'gym' : '', d.outside ? 'outside' : '',
      !d.gym && d.planned && ds >= t ? 'planned' : '', !d.gym && d.planned && ds < t && ds >= first ? 'missed' : ''].join(' ');
    cells += `<div class="${cls}" data-act="day" data-d="${ds}">${Number(ds.slice(8))}${d.steps ? `<span class="st">${(d.steps / 1000).toFixed(1).replace('.', ',')}k</span>` : ''}</div>`;
  }
  const prev = new Date(base); prev.setMonth(prev.getMonth() - 1); const next = new Date(base); next.setMonth(next.getMonth() + 1);
  let h = `<div class="card"><div class="row between"><button class="btn sec small" data-act="calMonth" data-m="${prev.getFullYear()}-${pad(prev.getMonth() + 1)}">‹</button>
    <b>${MONTHS[base.getMonth()]} ${base.getFullYear()}</b><button class="btn sec small" data-act="calMonth" data-m="${next.getFullYear()}-${pad(next.getMonth() + 1)}">›</button></div>
    <div class="cal mt">${cells}</div>
    <div class="legend"><span><i style="background:var(--accent)"></i>зал</span><span><i style="background:var(--outside)"></i>вне зала</span>
    <span><i style="border:2px dashed var(--hint)"></i>по графику</span><span><i style="background:var(--danger);border-radius:50%"></i>пропуск</span></div></div>
    <div class="card"><div class="stats"><div class="stat"><b>${mGym}</b><span>в зале${mPlanned ? ' / план ' + mPlanned : ''}</span></div>
    <div class="stat"><b>${mOut}</b><span>вне зала</span></div><div class="stat"><b>${mStepDays ? fint(Math.round(mSteps / mStepDays)) : '—'}</b><span>шагов/день</span></div></div></div>`;
  const list = datedWorkouts().filter(w => w.date.slice(0, 7) === ym).sort((a, b) => sortKey(b) < sortKey(a) ? -1 : 1);
  h += `<div class="section-title">Тренировки за месяц</div>` + (list.length ? `<div class="list">${list.map(workoutItem).join('')}</div>` : '<div class="empty">Нет тренировок</div>');
  h += `<button class="btn sec mt" data-act="go" data-v="schedule">⚙️ График посещений</button>`;
  return h;
};
function dayModal(ds) {
  const d = dayInfo(ds);
  modal(`<h2>${fmtDate(ds)}</h2>
    ${d.ws.length ? `<div class="list">${d.ws.map(workoutItem).join('')}</div>` : '<div class="hint">Тренировок нет</div>'}
    <div class="card"><div class="row"><span class="grow">👣 Шаги</span><input class="i" style="width:120px" inputmode="numeric" id="daySteps" value="${d.steps ?? ''}" placeholder="0"><button class="btn small" data-act="saveDaySteps" data-d="${ds}">OK</button></div></div>
    <div class="btns"><button class="btn" data-act="addGymOn" data-d="${ds}">+ Зал</button><button class="btn outside" data-act="startOutside" data-d="${ds}">+ Вне зала</button></div>`);
}
V.schedule = () => {
  setTitle('График посещений');
  const days = gymDays();
  return `<div class="card"><h3>Дни зала</h3><div class="chips">${DOW.map((d, i) => `<span class="chip ${days.includes(i + 1) ? 'on' : ''}" data-act="toggleDay" data-n="${i + 1}">${d}</span>`).join('')}</div>
    <label class="f mt"><span>Цель: посещений зала в неделю</span><input class="i" inputmode="numeric" data-set="weeklyGoal" value="${esc(setting('weeklyGoal', 3))}"></label>
    <div class="hint">Запланированные дни отмечаются в календаре пунктиром, пропущенные — красной точкой. Утреннее напоминание в Telegram приходит в дни зала, если включены триггеры в Apps Script.</div></div>`;
};

// ---- шаги
V.steps = () => {
  setTitle('Шаги');
  const goal = Number(setting('stepGoal', 8000)); const t = today();
  const days = []; for (let i = 29; i >= 0; i--) days.push(addDays(t, -i));
  const vals = days.map(d => S.steps[d] ? S.steps[d].steps || 0 : 0);
  const known = vals.filter(Boolean); const avg = known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : 0;
  const hit = vals.filter(v => v >= goal).length;
  const ts = S.steps[t];
  let h = `<div class="card"><div class="row between"><h2 style="margin:0">Сегодня</h2><span class="hint">${ts && ts.updatedAt ? 'обновлено ' + new Date(ts.updatedAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) + (ts.source ? ' · ' + esc(ts.source) : '') : ''}</span></div>
    <div class="big">${fint(ts ? ts.steps : 0)}</div><div class="progress"><div style="width:${Math.min(100, (ts ? ts.steps : 0) / goal * 100)}%"></div></div></div>
    <div class="card"><h3>30 дней</h3>${barChart(vals, days.map(d => d.slice(8)), goal)}
    <div class="stats mt"><div class="stat"><b>${fint(avg)}</b><span>в среднем</span></div><div class="stat"><b>${hit}</b><span>дней с целью</span></div><div class="stat"><b>${fint(goal)}</b><span>цель</span></div></div></div>
    <div class="card"><h3>Внести вручную</h3><div class="row"><input class="i" type="date" id="stDate" value="${t}"><input class="i" id="stVal" inputmode="numeric" placeholder="шаги"><button class="btn small" data-act="saveSteps">OK</button></div>
    <label class="f"><span>Цель шагов в день</span><input class="i" inputmode="numeric" data-set="stepGoal" value="${goal}"></label></div>
    <div class="card"><h3>Автоматически с iPhone</h3><div class="hint">Шаги из «Здоровья» отправляет команда в приложении «Команды» прямо в Google-таблицу (без открытия Telegram). Инструкция — в файле <b>docs/iphone-shortcut.md</b>.
    ${cfg.apiUrl ? `<br><br>Адрес: <code class="k">${esc(cfg.apiUrl)}</code>` : '<br><br>Сначала подключите Google-таблицу в настройках ⚙️.'}</div></div>`;
  return h;
};

// ---- настройки
V.settings = () => {
  setTitle('Настройки');
  const imported = setting('archiveImported', '') === '1';
  return `<div class="card"><h3>☁️ Google-таблица</h3>
    <label class="f"><span>URL веб-приложения Apps Script (…/exec)</span><input class="i" id="cfgUrl" value="${esc(cfg.apiUrl)}" placeholder="https://script.google.com/macros/s/…/exec"></label>
    ${inTG ? '<div class="hint">В Telegram доступ подтверждается подписью Telegram — ключ не нужен.</div>' : `<label class="f"><span>API-ключ (для входа из браузера)</span><input class="i" id="cfgKey" value="${esc(cfg.apiKey)}"></label>`}
    <div class="btns mt"><button class="btn" data-act="saveCfg">Сохранить и проверить</button><button class="btn sec" data-act="pullNow">Загрузить из таблицы</button></div>
    <div class="hint mt">Статус: ${cfg.apiUrl ? (sync.status === 'error' ? '⚠️ ' + esc(sync.err) : 'подключено') : 'данные только на этом устройстве'}. В очереди изменений: ${queue.length}.</div></div>
    <div class="card"><h3>Тренировка</h3><label class="f"><span>Таймер отдыха по умолчанию, сек (0 — выкл.)</span><input class="i" inputmode="numeric" data-set="restSec" value="${esc(setting('restSec', 90))}"></label>
    <label class="f"><span>Уведомление от бота, когда отдых закончился</span><select class="i" data-set="restPush"><option value="1" ${setting('restPush', '1') === '1' ? 'selected' : ''}>Включено</option><option value="0" ${setting('restPush', '1') === '0' ? 'selected' : ''}>Выключено</option></select></label>
    <div class="hint">Бот пришлёт сообщение в чат — обычное push-уведомление Telegram, даже если приложение свёрнуто. Нужна подключённая Google-таблица; максимум 5,5 мин отдыха.</div></div>
    <div class="card"><h3>Данные</h3>
      <button class="btn sec" data-act="importArchive">${imported ? '🔁 Повторно загрузить архив тренера' : '📒 Загрузить архив тренера'}</button>
      <div class="hint">${(window.SEED_ARCHIVE ? window.SEED_ARCHIVE.workouts.length : 0)} тренировок и ${(window.SEED_ARCHIVE ? window.SEED_ARCHIVE.exercises.length : 0)} упражнений из документа с тренером. Повторная загрузка не создаёт дублей.</div>
      <button class="btn sec mt" data-act="exportJson">⬇️ Экспорт всех данных (JSON)</button>
      <button class="btn danger mt" data-act="resetLocal">Очистить локальные данные</button></div>
    <div class="hint center">Telegram: ${inTG ? 'Mini App ' + esc(tg.version) + ', ' + esc(tg.platform) : 'открыто в браузере'}</div>`;
};

// ------------------------------------------------------------------ модалки
function modal(html) { const m = $('#modal'); m.innerHTML = `<div class="sheet">${html}</div>`; m.hidden = false; }
function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

// ------------------------------------------------------------------ таймер отдыха
// У каждого упражнения свой таймер (ключ — тренировка + упражнение): при суперсете/чередовании
// отдых одного упражнения продолжает идти, пока делаешь другое.
const rests = {}; let restTick = null;
const restPushOn = () => !!cfg.apiUrl && setting('restPush', '1') === '1';
const restKey = (wid, exId) => wid + '|' + exId;
function startRest(s, sec, text) {
  const key = restKey(s.workoutId, s.exerciseId);
  if (sec == null) sec = Number(setting('restSec', 90));
  if (!sec || sec <= 0) { stopRest(key); return; } // 0 — без паузы (дропсет)
  const old = rests[key];
  if (old && restPushOn()) api('restCancel', { id: old.id }, { keepalive: true }).catch(() => {});
  const r = rests[key] = { key, ex: s.exerciseId, end: Date.now() + sec * 1000, id: uid('r'), armed: false };
  if (!restTick) restTick = setInterval(drawRest, 500);
  drawRest();
  // уведомление от бота: сервер досчитает время, даже если приложение свёрнуто
  if (restPushOn()) {
    const id = r.id;
    api('restStart', { id, endAt: r.end, text: text || '' }, { keepalive: true }).catch(() => {});
    // сервер отвечает на restStart только после отдыха, поэтому приём подтверждаем отдельным запросом
    const check = (n) => setTimeout(() => {
      if (rests[key] !== r) return;
      api('restCheck', { id }).then(j => { if (rests[key] === r) { r.armed = !!j.armed; drawRest(); if (!j.armed && n < 4) check(n + 1); } }).catch(() => { if (n < 4) check(n + 1); });
    }, n === 0 ? 1200 : 1500);
    check(0);
  }
}
/** Во время тренировки держим соединение с Google «тёплым», чтобы restStart успевал уйти до сворачивания Telegram. */
setInterval(() => {
  if (restPushOn() && document.visibilityState === 'visible' && activeWorkout()) fetch(cfg.apiUrl, { method: 'GET', cache: 'no-store' }).catch(() => {});
}, 20000);
/** Остановить таймер упражнения (key) или все таймеры (без аргумента). */
function stopRest(key) {
  const keys = key ? [key] : Object.keys(rests);
  keys.forEach(k => { const r = rests[k]; if (!r) return; delete rests[k]; if (restPushOn()) api('restCancel', { id: r.id }, { keepalive: true }).catch(() => {}); });
  drawRest();
}
/** Текст для уведомления: что делать дальше. Сначала — следующий подход этого же упражнения. */
function nextSetText(s) {
  const sets = workoutSets(s.workoutId);
  const same = sets.find(x => !x.done && x.exerciseId === s.exerciseId && x.order === s.order);
  const nx = same || sets.find(x => !x.done && (x.order > s.order || (x.order === s.order && x.setNo > s.setNo)));
  if (!nx) return 'Это был последний подход 💪';
  return (same ? 'Можно: ' : 'Дальше: ') + exName(nx.exerciseId) + ' — подход ' + nx.setNo + (nx.weight != null ? ', ' + fw(nx.weight) + ' кг' : '') + (nx.reps != null ? ' × ' + nx.reps : '');
}
const fmtLeft = (left) => Math.floor(left / 60) + ':' + pad(left % 60);
function drawRest() {
  const bar = $('#restbar'); const now = Date.now();
  Object.values(rests).forEach(r => {
    if (r.end - now > 0) return;
    delete rests[r.key]; haptic('success');
    toast('Отдых окончен — можно: ' + exName(r.ex) + ' 💪', 3000);
  });
  const list = Object.values(rests); // порядок постоянный — строки не прыгают при +30
  if (!list.length) { clearInterval(restTick); restTick = null; }
  // плашки «отдых / можно» в карточках упражнений
  document.querySelectorAll('[data-restk]').forEach(el => {
    const r = rests[el.dataset.restk]; const left = r ? Math.round((r.end - now) / 1000) : 0;
    const v = r ? '⏱ ' + fmtLeft(left) : (el.dataset.started === '1' ? '✅ можно' : '');
    if (el.textContent !== v) { el.textContent = v; el.classList.toggle('on', !!r); }
  });
  if (!list.length) { bar.hidden = true; bar.innerHTML = ''; return; }
  if (document.visibilityState === 'hidden') return;
  const many = list.length > 1;
  bar.hidden = false; bar.innerHTML = list.map(r => {
    const left = Math.max(0, Math.round((r.end - now) / 1000));
    const bell = restPushOn() ? (r.armed ? '<span title="бот пришлёт уведомление">🔔</span>' : '<span title="передаю таймер боту…" style="opacity:.6">⏳</span>') : '';
    return `<div class="rrow">${many ? `<span class="rname">${esc(exName(r.ex))}</span>` : '⏱ Отдых'} <b>${fmtLeft(left)}</b>${bell}<button data-act="restAdd" data-k="${esc(r.key)}">+30</button><button data-act="restStop" data-k="${esc(r.key)}">✕</button></div>`;
  }).join('');
}

// ------------------------------------------------------------------ действия
const A = {
  back, tab: (d) => tab(d.v), go: (d) => { closeModal(); go(d.v, { id: d.id }); },
  syncNow: () => pull(),
  startMenu, startEmpty, startOutside: (d) => startOutside(d.d), startProgram: (d) => startProgram(d.id), startFrom: (d) => startFrom(d.id),
  day: (d) => dayModal(d.d),
  calMonth: (d) => { cur().month = d.m; render(); },
  addGymOn: (d) => { const w = newWorkout({ date: d.d, status: 'done', startedAt: '' }); closeModal(); go('workout', { id: w.id }); },
  saveDaySteps: (d) => { const v = num($('#daySteps').value); if (v == null) return; put('steps', { id: d.d, date: d.d, steps: Math.round(v), source: 'вручную' }); closeModal(); render(); },
  saveSteps: () => { const ds = $('#stDate').value, v = num($('#stVal').value); if (!ds || v == null) return toast('Укажите дату и шаги'); put('steps', { id: ds, date: ds, steps: Math.round(v), source: 'вручную' }); render(); },
  toggleDay: (d) => { const s = new Set(gymDays()); const n = Number(d.n); s.has(n) ? s.delete(n) : s.add(n); setSetting('gymDays', [...s].sort().join(',')); render(); },

  pickExercise: (d) => pickExercise((exId) => {
    const sets = workoutSets(d.wid); const order = sets.length ? Math.max(...sets.map(s => s.order)) + 1 : 1;
    const h = exerciseHistory(exId, d.wid)[0];
    const tpl = h ? h.sets : [{ weight: null, reps: 10 }, { weight: null, reps: 10 }, { weight: null, reps: 10 }];
    put('sets', tpl.map((s, i) => ({ id: uid('s'), workoutId: d.wid, exerciseId: exId, order, setNo: i + 1, weight: s.weight, reps: s.reps, rest: s.rest ?? null, done: 0, note: '' })));
    closeModal(); render();
  }),
  pickEx: (d) => pickExercise.cb && pickExercise.cb(d.id),
  openEx: (d) => go('exercise', { id: d.id }),
  newExerciseFromPicker: () => { const name = ($('#exSearch').value || '').trim(); newExerciseModal(name, (id) => pickExercise.cb && pickExercise.cb(id)); },
  newExercise: () => newExerciseModal('', (id) => { closeModal(); go('exercise', { id }); }),
  createEx: () => {
    const name = $('#neName').value.trim(); if (!name) return toast('Введите название');
    const e = { id: uid('ex'), name, category: $('#neCat').value, muscle: $('#neMus').value, aliases: '', notes: '', archived: 0 };
    put('exercises', e); const cb = A.createEx.cb; closeModal(); cb && cb(e.id);
  },
  archiveEx: async (d) => { if (await confirmAsk('Скрыть упражнение из списков? История сохранится.')) { const e = S.exercises[d.id]; e.archived = 1; put('exercises', e); back(); } },

  addSet: (d) => {
    const g = workoutSets(d.wid).filter(s => s.order === Number(d.order)); const last = g[g.length - 1] || {};
    put('sets', { id: uid('s'), workoutId: d.wid, exerciseId: d.ex, order: Number(d.order), setNo: g.length + 1, weight: last.weight ?? null, reps: last.reps ?? null, rest: last.rest ?? null, done: 0, note: '' }); render();
  },
  delSet: (d) => { del('sets', d.id); render(); },
  toggleSet: (d) => { const s = S.sets[d.id]; s.done = s.done ? 0 : 1; put('sets', s); if (s.done) { haptic('medium'); startRest(s, s.rest, nextSetText(s)); } render(); },
  removeEx: async (d) => { if (!await confirmAsk('Убрать «' + exName(d.ex) + '» из тренировки?')) return; stopRest(restKey(d.wid, d.ex)); del('sets', workoutSets(d.wid).filter(s => s.order === Number(d.order)).map(s => s.id)); render(); },
  replaceEx: (d) => pickExercise((exId) => {
    const order = Number(d.order); const all = workoutSets(d.wid);
    const g = all.filter(s => s.order === order && s.exerciseId === d.ex);
    if (exId === d.ex) return closeModal();
    const done = g.filter(s => s.done), undone = g.filter(s => !s.done);
    const hs = (exerciseHistory(exId, d.wid)[0] || {}).sets || [];
    const lastW = hs.length ? hs[hs.length - 1].weight : null;
    // план (повторы, отдых) берём из заменяемого упражнения, вес — из прошлого раза нового
    const plan = undone.length ? undone : (g.length ? [g[g.length - 1]] : [{ reps: 10 }]);
    let newOrder = order;
    if (done.length) { // сделанные подходы остаются в истории старого упражнения, новое встаёт следом
      newOrder = order + 1;
      const shift = all.filter(s => s.order > order); shift.forEach(s => { s.order += 1; }); if (shift.length) put('sets', shift);
    }
    if (undone.length) del('sets', undone.map(s => s.id));
    put('sets', plan.map((s, i) => ({ id: uid('s'), workoutId: d.wid, exerciseId: exId, order: newOrder, setNo: i + 1,
      weight: hs[i] && hs[i].weight != null ? hs[i].weight : lastW ?? null, reps: s.reps ?? null, rest: s.rest ?? null, done: 0, note: '' })));
    stopRest(restKey(d.wid, d.ex));
    closeModal(); render(); toast('Заменено на «' + exName(exId) + '»');
  }, 'Заменить «' + exName(d.ex) + '» на…'),
  moveEx: (d) => {
    const groups = groupSets(workoutSets(d.wid)); const i = groups.findIndex(g => g.order === Number(d.order)); const j = i + Number(d.dir);
    if (j < 0 || j >= groups.length) return;
    [groups[i], groups[j]] = [groups[j], groups[i]];
    const upd = []; groups.forEach((g, k) => g.sets.forEach(s => { if (s.order !== k + 1) { s.order = k + 1; upd.push(s); } }));
    if (upd.length) put('sets', upd); render();
  },
  finishWorkout: (d) => {
    const w = S.workouts[d.id];
    const undone = workoutSets(w.id).filter(s => !s.done);
    if (undone.length) del('sets', undone.filter(s => w.kind === 'gym').map(s => s.id)); // невыполненные подходы не сохраняем
    w.status = 'done'; w.finishedAt = new Date().toISOString();
    if (w.durationMin == null && w.startedAt) w.durationMin = Math.max(1, Math.round((Date.now() - new Date(w.startedAt)) / 60000));
    put('workouts', w); haptic('success'); stopRest();
    stack = [{ v: 'home' }, { v: 'workoutView', id: w.id }]; render(); toast('Тренировка сохранена 💪');
  },
  deleteWorkout: async (d) => {
    if (!await confirmAsk('Удалить тренировку целиком?')) return;
    del('sets', workoutSets(d.id).map(s => s.id)); del('workouts', d.id); stack = [{ v: 'home' }]; render();
  },
  toProgram: (d) => {
    const w = S.workouts[d.id];
    const items = groupSets(workoutSets(w.id)).map(g => { const ws = g.sets.map(s => s.weight).filter(x => x != null);
      const same = g.sets.every(s => s.reps === g.sets[0].reps && s.weight === g.sets[0].weight && (s.rest ?? null) === (g.sets[0].rest ?? null));
      const it = { exerciseId: g.exerciseId, sets: g.sets.length, reps: g.sets[0].reps ?? 'max', weight: ws.length ? Math.max(...ws) : '', rest: g.sets[0].rest ?? '', note: '' };
      if (!same) it.detail = g.sets.map(s => ({ reps: s.reps ?? '', weight: s.weight ?? '', rest: s.rest ?? '' }));
      return it; });
    const p = { id: uid('p'), name: w.title || 'Новая программа', notes: '', items, archived: 0 };
    put('programs', p); go('program', { id: p.id }); toast('Программа создана');
  },
  newProgram: () => { const p = { id: uid('p'), name: 'Новая программа', notes: '', items: [], archived: 0 }; put('programs', p); go('program', { id: p.id }); },
  progAdd: () => { const pid = cur().id; pickExercise((exId) => { const p = S.programs[pid]; p.items = (p.items || []).concat([{ exerciseId: exId, sets: 3, reps: 10, weight: '', note: '' }]); put('programs', p); closeModal(); render(); }); },
  progDetail: (d) => {
    const p = S.programs[cur().id]; const it = p.items[Number(d.i)];
    if (d.on === '1') { it.detail = progItemSets(it).map(x => ({ reps: x.reps ?? '', weight: x.weight ?? '', rest: x.rest ?? '' })); }
    else { const f = it.detail && it.detail[0] || {}; it.sets = (it.detail || []).length || it.sets; it.reps = f.reps ?? it.reps; it.weight = f.weight ?? it.weight; it.rest = f.rest ?? it.rest; delete it.detail; }
    put('programs', p); render();
  },
  progSetAdd: (d) => { const p = S.programs[cur().id]; const it = p.items[Number(d.i)]; const last = it.detail[it.detail.length - 1] || {}; it.detail.push({ reps: last.reps ?? '', weight: last.weight ?? '', rest: last.rest ?? '' }); it.sets = it.detail.length; put('programs', p); render(); },
  progSetDel: (d) => { const p = S.programs[cur().id]; const it = p.items[Number(d.i)]; it.detail.splice(Number(d.j), 1); it.sets = it.detail.length; if (!it.detail.length) { delete it.detail; it.sets = 1; } put('programs', p); render(); },
  progDel: (d) => { const p = S.programs[cur().id]; p.items.splice(Number(d.i), 1); put('programs', p); render(); },
  progMove: (d) => { const p = S.programs[cur().id]; const i = Number(d.i), j = i + Number(d.dir); if (j < 0 || j >= p.items.length) return; [p.items[i], p.items[j]] = [p.items[j], p.items[i]]; put('programs', p); render(); },
  delProgram: async (d) => { if (await confirmAsk('Удалить программу?')) { del('programs', d.id); back(); } },

  saveCfg: async () => {
    cfg.apiUrl = $('#cfgUrl').value.trim(); if ($('#cfgKey')) cfg.apiKey = $('#cfgKey').value.trim(); saveCfg();
    if (!cfg.apiUrl) { toast('Сохранено: работаем локально'); return render(); }
    try { await api('ping'); toast('Подключено ✅'); await flush(); await pull(true); } catch (e) { toast('Ошибка: ' + e.message, 4000); }
    render();
  },
  pullNow: () => pull(),
  importArchive: async () => {
    const seed = window.SEED_ARCHIVE; if (!seed) return toast('Файл архива не найден');
    if (setting('archiveImported', '') === '1' && !await confirmAsk('Архив уже загружен. Загрузить повторно (перезапишет записи архива)?')) return;
    const exNew = seed.exercises.filter(e => !S.exercises[e.id]).map(e => Object.assign({ archived: 0 }, e));
    if (exNew.length) put('exercises', exNew);
    put('workouts', seed.workouts.map(w => Object.assign({}, w)));
    for (let i = 0; i < seed.sets.length; i += 400) put('sets', seed.sets.slice(i, i + 400).map(s => Object.assign({}, s)));
    setSetting('archiveImported', '1');
    toast('Архив загружен: ' + seed.workouts.length + ' тренировок'); render();
  },
  exportJson: () => {
    const blob = new Blob([JSON.stringify(S, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'trainings-' + today() + '.json'; a.click();
  },
  resetLocal: async () => { if (await confirmAsk('Удалить локальную копию? Данные в Google-таблице останутся.' + (queue.length ? ' Внимание: ' + queue.length + ' изменений ещё не отправлены!' : ''))) { localStorage.removeItem(LS.state); localStorage.removeItem(LS.queue); S = emptyState(); queue = []; render(); pull(true); } },
  restAdd: (d) => { const r = rests[d.k]; if (!r) return; r.end += 30000; drawRest(); if (restPushOn()) api('restUpdate', { id: r.id, endAt: r.end }, { keepalive: true }).catch(() => {}); },
  restStop: (d) => stopRest(d.k),
};
function newExerciseModal(name, cb) {
  A.createEx.cb = cb;
  modal(`<h2>Новое упражнение</h2><label class="f"><span>Название</span><input class="i" id="neName" value="${esc(name)}"></label>
    <div class="row"><label class="f grow"><span>Тип</span><select class="i" id="neCat">${CATEGORIES.map(c => `<option>${c}</option>`).join('')}</select></label>
    <label class="f grow"><span>Группа мышц</span><select class="i" id="neMus">${MUSCLES.map(c => `<option>${c}</option>`).join('')}</select></label></div>
    <button class="btn mt" data-act="createEx">Создать</button>`);
}

// ------------------------------------------------------------------ события
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]'); if (!el) { const tb = e.target.closest('[data-tab]'); if (tb) tab(tb.dataset.tab); return; }
  const fn = A[el.dataset.act]; if (fn) { e.preventDefault(); fn(el.dataset, el); }
});
document.addEventListener('change', (e) => {
  const el = e.target, c = cur();
  if (el.dataset.sf) { const s = S.sets[el.dataset.id]; if (!s) return; s[el.dataset.sf] = num(el.value); put('sets', s); return; }
  if (el.dataset.wf) { const w = S.workouts[c.id]; const f = el.dataset.wf; w[f] = (f === 'durationMin' || f === 'distanceKm') ? num(el.value) : el.value; put('workouts', w); return; }
  if (el.dataset.pf) { const p = S.programs[c.id]; p[el.dataset.pf] = el.value; put('programs', p); return; }
  if (el.dataset.pd !== undefined) { const p = S.programs[c.id]; p.items[Number(el.dataset.pd)].detail[Number(el.dataset.j)][el.dataset.k] = el.value.trim(); put('programs', p); return; }
  if (el.dataset.pi !== undefined) { const p = S.programs[c.id]; p.items[Number(el.dataset.pi)][el.dataset.k] = el.value; put('programs', p); return; }
  if (el.dataset.ef) { const x = S.exercises[c.id]; x[el.dataset.ef] = el.value; put('exercises', x); if (el.dataset.ef === 'name') setTitle(x.name); return; }
  if (el.dataset.set) { setSetting(el.dataset.set, el.value.trim()); render(); }
});

// ------------------------------------------------------------------ рендер
function render() {
  const c = cur(); const fn = V[c.v] || V.home;
  $('#app').innerHTML = fn(c);
  if (document.querySelector('[data-restk]')) drawRest();
  const root = stack[0].v;
  document.querySelectorAll('#tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === root));
  if (inTG && tg.BackButton) { stack.length > 1 ? tg.BackButton.show() : tg.BackButton.hide(); }
}

// ------------------------------------------------------------------ запуск
async function init() {
  if (tg) { try { tg.ready(); tg.expand(); tg.BackButton.onClick(back); if (tg.disableVerticalSwipes) tg.disableVerticalSwipes(); } catch (e) {} }
  loadLocal();
  await loadCloudCfg();
  render();
  if (cfg.apiUrl) pull(true);
  else if (!Object.keys(S.exercises).length && window.SEED_ARCHIVE) toast('Подсказка: загрузите архив тренера в ⚙️ Настройках', 3500);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && cfg.apiUrl) { if (!activeWorkout()) pull(true); else { sync.status = 'ok'; flush(); } } else if (document.visibilityState === 'hidden') flush(); });
  setInterval(() => { if (cfg.apiUrl && queue.length && !sync.busy) flush(); }, 30000);
}
init();
})();
