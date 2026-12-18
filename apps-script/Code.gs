/**
 * Объекты СКПБ — серверная часть (Google Apps Script).
 *
 * Хранит объекты в этой Google Таблице (лист «Объекты»), фото и паспорта —
 * в папке Google Диска, и передаёт паспорта ИИ Claude для разбора.
 *
 * Свойства скрипта (Настройки проекта → Свойства скрипта):
 *   ACCESS_CODE        — код доступа, который сотрудники вводят при входе (обязательно)
 *   ANTHROPIC_API_KEY  — ключ API Claude для разбора паспортов (необязательно)
 *   FOLDER_ID          — ID папки Диска для фото (создаётся сама при первой загрузке)
 *
 * Развёртывание: «Начать развёртывание» → «Веб-приложение»,
 * «Выполнять как: я», «Доступ: все». Ссылку /exec вставьте в config.js сайта.
 */

var SHEET = 'Объекты';
var HEAD = ['id', 'Обновлён', 'Город', 'Название', 'Стадия', 'Статус', 'Внёс', 'Данные'];
var CHUNK = 45000;          // в одной ячейке не больше 50 000 символов
var MODEL = 'claude-opus-5-5';
var STAGES = { design: 'Проектирование', permit: 'Разрешительная документация', prep: 'Подготовка площадки', pit: 'Котлован, нулевой цикл', frame: 'Монолит, каркас', facade: 'Кровля и фасад', mep: 'Инженерия и отделка', landscape: 'Благоустройство', commission: 'Ввод в эксплуатацию', done: 'Сдан' };

function doGet() {
  return out_({ ok: true, service: 'skpb' });
}

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (x) { return out_({ ok: false, code: 'bad_request' }); }
  var props = PropertiesService.getScriptProperties();
  var code = props.getProperty('ACCESS_CODE');
  if (!code) return out_({ ok: false, code: 'setup', message: 'В свойствах скрипта не задан ACCESS_CODE' });
  if (String(req.code || '').trim() !== String(code).trim()) return out_({ ok: false, code: 'auth' });
  try {
    switch (req.action) {
      case 'ping':   return out_({ ok: true, ai: !!props.getProperty('ANTHROPIC_API_KEY') });
      case 'list':   return out_({ ok: true, objects: list_() });
      case 'put':    return out_({ ok: true, object: put_(req.id, req.data) });
      case 'del':    del_(req.id); return out_({ ok: true });
      case 'upload': return out_({ ok: true, id: upload_(req) });
      case 'file':   return out_(Object.assign({ ok: true }, file_(req.id)));
      case 'ai':     return out_({ ok: true, data: ai_(req) });
    }
    return out_({ ok: false, code: 'bad_request', message: 'Неизвестное действие' });
  } catch (err) {
    return out_({ ok: false, code: err.code || 'error', message: String(err.message || err) });
  }
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function fail_(code, message) { var e = new Error(message || code); e.code = code; throw e; }

/* ---------- таблица ---------- */

function sheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET);
  if (!sh) {
    sh = ss.insertSheet(SHEET);
    sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('@');
  }
  return sh;
}

function rows_(sh) {
  var n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, sh.getLastColumn()).getValues();
}

function parse_(r) {
  var json = '';
  for (var i = 7; i < r.length; i++) json += r[i] || '';
  if (!json) return null;
  try { var o = JSON.parse(json); o.id = String(r[0]); return o; } catch (x) { return null; }
}

function list_() {
  return rows_(sheet_()).map(parse_).filter(function (o) { return o; })
    .sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
}

function findRow_(sh, id) {
  var n = sh.getLastRow() - 1;
  if (n < 1) return 0;
  var ids = sh.getRange(2, 1, n, 1).getValues();
  for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 2;
  return 0;
}

function unionBy_(a, b, key) {
  var m = {}, res = [];
  (a || []).concat(b || []).forEach(function (x) { if (x) m[key(x)] = x; });
  for (var k in m) res.push(m[k]);
  return res.sort(function (x, y) { return (x.t || 0) - (y.t || 0); });
}

function writeRow_(sh, row, o) {
  var json = JSON.stringify(o), parts = [];
  for (var i = 0; i < json.length; i += CHUNK) parts.push(json.slice(i, i + CHUNK));
  var stage = STAGES[o.stage] || o.stage || '';
  var vals = [o.id, new Date(o.updatedAt || Date.now()), o.city || '', o.name || '', stage, o.status || '', o.createdBy || ''].concat(parts);
  var width = Math.max(sh.getLastColumn(), vals.length);
  while (vals.length < width) vals.push('');
  if (sh.getMaxColumns() < width) sh.insertColumnsAfter(sh.getMaxColumns(), width - sh.getMaxColumns());
  sh.getRange(row, 1, 1, width).setValues([vals]);
}

function put_(id, data) {
  if (!data || typeof data !== 'object') fail_('bad_request', 'Нет данных');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = sheet_(), row = id ? findRow_(sh, id) : 0, o;
    if (row) {
      var old = parse_(sh.getRange(row, 1, 1, sh.getLastColumn()).getValues()[0]) || {};
      o = Object.assign({}, old, data);
      // визиты и историю не теряем, если двое сохраняли одновременно
      o.visits = unionBy_(old.visits, data.visits, function (v) { return v.id; });
      o.log = unionBy_(old.log, data.log, function (l) { return l.t + '|' + l.by + '|' + l.w; }).slice(-60);
      o.lastVisitAt = Math.max(old.lastVisitAt || 0, data.lastVisitAt || 0) || o.lastVisitAt;
      o.id = String(id);
    } else {
      o = Object.assign({}, data);
      o.id = id ? String(id) : Utilities.getUuid();
      row = sh.getLastRow() + 1;
    }
    writeRow_(sh, row, o);
    return o;
  } finally { lock.releaseLock(); }
}

function del_(id) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = sheet_(), row = findRow_(sh, id);
    if (row) sh.deleteRow(row);
  } finally { lock.releaseLock(); }
}

/* ---------- файлы ---------- */

function folder_() {
  var props = PropertiesService.getScriptProperties();
  var fid = props.getProperty('FOLDER_ID');
  if (fid) { try { return DriveApp.getFolderById(fid); } catch (x) {} }
  var f = DriveApp.createFolder('Объекты СКПБ — фото и паспорта');
  props.setProperty('FOLDER_ID', f.getId());
  return f;
}

function upload_(req) {
  if (!req.data) fail_('bad_request', 'Пустой файл');
  var blob = Utilities.newBlob(Utilities.base64Decode(req.data), req.type || 'application/octet-stream', req.name || 'file');
  var file = folder_().createFile(blob);
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (x) {}
  return file.getId();
}

function file_(id) {
  var f = DriveApp.getFileById(id);
  var b = f.getBlob();
  return { name: f.getName(), type: b.getContentType(), data: Utilities.base64Encode(b.getBytes()) };
}

/* ---------- ИИ ---------- */

function ai_(req) {
  var key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!key) fail_('no_ai', 'В свойствах скрипта не задан ANTHROPIC_API_KEY');
  var keys = (req.keys || []).filter(function (k) { return /^[a-zA-Z]+$/.test(k); });
  if (!keys.length) fail_('bad_request', 'Нет полей');
  var props = {};
  keys.forEach(function (k) { props[k] = { type: 'string' }; });

  var content = [];
  (req.pdfs || []).forEach(function (d) {
    content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: d } });
  });
  (req.images || []).forEach(function (im) {
    content.push({ type: 'image', source: { type: 'base64', media_type: im.type || 'image/jpeg', data: im.data } });
  });
  content.push({ type: 'text', text: String(req.prompt || '') });

  var body = {
    model: MODEL,
    max_tokens: 16000,
    output_config: {
      effort: 'low',
      format: { type: 'json_schema', schema: { type: 'object', properties: props, required: keys, additionalProperties: false } }
    },
    fallbacks: 'default',
    messages: [{ role: 'user', content: content }]
  };
  var res = claude_(key, body, true);
  if (res.code === 400 && /fallback/i.test(res.text)) {   // если резервные модели недоступны для аккаунта
    delete body.fallbacks;
    res = claude_(key, body, false);
  }
  var j = {};
  try { j = JSON.parse(res.text); } catch (x) {}
  if (res.code !== 200) {
    var msg = (j.error && j.error.message) || res.text.slice(0, 300);
    if (res.code === 401 || res.code === 403) fail_('ai_key', 'Ключ ИИ не подошёл: проверьте ANTHROPIC_API_KEY');
    if (res.code === 429 || res.code === 529) fail_('rate_limited', msg);
    if (res.code === 413 || /too long|too large|exceed/i.test(msg)) fail_('prompt_too_large', msg);
    if (/credit balance/i.test(msg)) fail_('no_credits', msg);
    fail_('ai_error', msg);
  }
  if (j.stop_reason === 'refusal') fail_('refused', 'ИИ отказался обрабатывать материалы');
  var text = (j.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
  try { return JSON.parse(text); } catch (x) { fail_('invalid_json', 'ИИ ответил не по формату'); }
}

function claude_(key, body, beta) {
  var headers = { 'x-api-key': key, 'anthropic-version': '2026-10-21' };
  if (beta) headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
  var r = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', headers: headers,
    payload: JSON.stringify(body), muteHttpExceptions: true
  });
  return { code: r.getResponseCode(), text: r.getContentText() };
}

/** Запустите один раз из редактора, чтобы выдать скрипту доступы к Таблице, Диску и интернету. */
function setup() {
  sheet_();
  folder_();
  UrlFetchApp.fetch('https://api.anthropic.com', { muteHttpExceptions: true });
  Logger.log('Готово. Теперь задайте свойства ACCESS_CODE и ANTHROPIC_API_KEY и разверните веб-приложение.');
}
