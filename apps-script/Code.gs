/**
 * Объекты СКПБ — серверная часть (Google Apps Script).
 *
 * Хранит объекты в этой Google Таблице (лист «Объекты»), фото и паспорта —
 * в папке Google Диска, и передаёт паспорта ИИ Claude для разбора.
 *
 * Код доступа сотрудников и ключ ИИ задаются в админ-панели сайта (/admin/):
 * вход по почте @alina.kz и паролю админки. Скрипт сам хранит их в свойствах:
 *   ACCESS_CODE, ANTHROPIC_API_KEY, ADMIN_PASSWORD_HASH, ADMIN_SECRET, FOLDER_ID.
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
  try {
    if (req.action === 'adminLogin') return out_(Object.assign({ ok: true }, adminLogin_(req)));
    var who = auth_(req, props);
    var admin = who.role === 'admin';
    switch (req.action) {
      case 'ping':   return out_({ ok: true, ai: !!props.getProperty('ANTHROPIC_API_KEY'), role: who.role });
      case 'list':   return out_({ ok: true, objects: list_() });
      case 'put':
        var o = put_(req.id, req.data);
        if (admin) journal_(who.email, (req.id ? 'Изменил объект' : 'Добавил объект') + ' «' + (o.name || '') + '»');
        return out_({ ok: true, object: o });
      case 'del':
        var name = del_(req.id);
        if (admin) journal_(who.email, 'Удалил объект «' + (name || req.id) + '»');
        return out_({ ok: true });
      case 'upload': return out_({ ok: true, id: upload_(req) });
      case 'file':   return out_(Object.assign({ ok: true }, file_(req.id)));
      case 'ai':     return out_({ ok: true, data: ai_(req) });
      case 'extract': return out_({ ok: true, text: extract_(req.id) });
      case 'settings':
        if (!admin) fail_('auth');
        return out_(Object.assign({ ok: true }, settings_()));
      case 'saveSettings':
        if (!admin) fail_('auth');
        return out_(Object.assign({ ok: true }, saveSettings_(req, who.email)));
    }
    return out_({ ok: false, code: 'bad_request', message: 'Неизвестное действие' });
  } catch (err) {
    return out_({ ok: false, code: err.code || 'error', message: String(err.message || err) });
  }
}

/* ---------- доступ ---------- */

// Отпечаток (SHA-256) пароля админки. Сам пароль в коде не хранится.
// Пароль можно сменить в админке: «Настройки» → «Пароль админки».
var ADMIN_HASH = 'd1b8637d85474782830752e337b2129f4702056dc8b31818d72a2094133a0f69';
var ADMIN_DOMAIN = /^[^@\s]+@alina\.kz$/i;
var TOKEN_DAYS = 14;

function auth_(req, props) {
  if (req.token) {
    var email = verifyToken_(req.token);
    if (!email) fail_('auth', 'Сессия админки истекла, войдите заново');
    return { role: 'admin', email: email };
  }
  var code = props.getProperty('ACCESS_CODE');
  if (!code || String(req.code || '').trim() !== String(code).trim()) fail_('auth');
  return { role: 'staff' };
}

function sha256_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s || ''), Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

function secret_() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty('ADMIN_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('ADMIN_SECRET', s); }
  return s;
}

function sign_(payload) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(payload, secret_()));
}

function makeToken_(email) {
  var payload = Utilities.base64EncodeWebSafe(email + '|' + (Date.now() + TOKEN_DAYS * 864e5), Utilities.Charset.UTF_8);
  return payload + '.' + sign_(payload);
}

function verifyToken_(token) {
  var parts = String(token).split('.');
  if (parts.length !== 2 || sign_(parts[0]) !== parts[1]) return '';
  var data = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8').split('|');
  if (+data[1] < Date.now()) return '';
  return data[0];
}

function adminLogin_(req) {
  var email = String(req.email || '').trim().toLowerCase();
  if (!ADMIN_DOMAIN.test(email)) fail_('bad_email', 'Войти можно только с почтой @alina.kz');
  var cache = CacheService.getScriptCache();
  var fails = +(cache.get('admin_fails') || 0);
  if (fails >= 10) fail_('locked', 'Слишком много неверных попыток. Попробуйте через 15 минут');
  var hash = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD_HASH') || ADMIN_HASH;
  if (sha256_(req.password) !== hash) {
    cache.put('admin_fails', String(fails + 1), 900);
    journal_(email, 'Неверный пароль при входе');
    fail_('bad_password', 'Неверный пароль');
  }
  journal_(email, 'Вход в админку');
  return { token: makeToken_(email), email: email };
}

function settings_() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('ANTHROPIC_API_KEY') || '';
  var fid = props.getProperty('FOLDER_ID');
  var res = {
    accessCode: props.getProperty('ACCESS_CODE') || '',
    aiKey: key ? '…' + key.slice(-4) : '',
    sheetUrl: SpreadsheetApp.getActiveSpreadsheet().getUrl(),
    folderUrl: fid ? 'https://drive.google.com/drive/folders/' + fid : '',
    journal: []
  };
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Журнал');
  if (sh && sh.getLastRow() > 1) {
    var n = Math.min(50, sh.getLastRow() - 1);
    res.journal = sh.getRange(sh.getLastRow() - n + 1, 1, n, 3).getValues().reverse()
      .map(function (r) { return { t: new Date(r[0]).getTime(), by: String(r[1]), w: String(r[2]) }; });
  }
  return res;
}

function saveSettings_(req, email) {
  var props = PropertiesService.getScriptProperties();
  var res = {};
  if (req.accessCode != null) {
    var c = String(req.accessCode).trim();
    if (c.length < 4) fail_('bad_request', 'Код доступа — минимум 4 символа');
    props.setProperty('ACCESS_CODE', c);
    journal_(email, 'Сменил код доступа сотрудников');
  }
  if (req.aiKey != null) {
    var k = String(req.aiKey).trim();
    if (k) { props.setProperty('ANTHROPIC_API_KEY', k); journal_(email, 'Задал ключ ИИ'); }
    else { props.deleteProperty('ANTHROPIC_API_KEY'); journal_(email, 'Удалил ключ ИИ'); }
  }
  if (req.adminPassword != null) {
    var p = String(req.adminPassword);
    if (p.length < 8) fail_('bad_request', 'Пароль — минимум 8 символов');
    props.setProperty('ADMIN_PASSWORD_HASH', sha256_(p));
    props.setProperty('ADMIN_SECRET', Utilities.getUuid() + Utilities.getUuid()); // выход со всех устройств
    journal_(email, 'Сменил пароль админки');
    res.token = makeToken_(email);
  }
  return res;
}

function journal_(email, what) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName('Журнал');
    if (!sh) { sh = ss.insertSheet('Журнал'); sh.getRange(1, 1, 1, 3).setValues([['Когда', 'Кто', 'Что сделал']]).setFontWeight('bold'); sh.setFrozenRows(1); }
    sh.appendRow([new Date(), email, what]);
  } catch (x) {}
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
    var sh = sheet_(), row = findRow_(sh, id), name = '';
    if (row) { name = String(sh.getRange(row, 4).getValue() || ''); sh.deleteRow(row); }
    return name;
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

// Достаёт текст из файла, который браузер прочитать не может: .doc, .rtf, .odt, .ppt, .pptx.
// Google Диск конвертирует копию в Google Документ или Презентацию, текст выгружается, копия удаляется.
var CONVERT = {
  doc: 'application/vnd.google-apps.document', docx: 'application/vnd.google-apps.document',
  rtf: 'application/vnd.google-apps.document', odt: 'application/vnd.google-apps.document',
  txt: 'application/vnd.google-apps.document',
  ppt: 'application/vnd.google-apps.presentation', pptx: 'application/vnd.google-apps.presentation',
  odp: 'application/vnd.google-apps.presentation'
};

function extract_(id) {
  var src = DriveApp.getFileById(id);
  var ext = (String(src.getName()).match(/\.([a-z0-9]+)$/i) || [])[1];
  var target = CONVERT[String(ext || '').toLowerCase()];
  if (!target) fail_('bad_format', 'Этот формат не поддерживается');
  var auth = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  var copy = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + id + '/copy', {
    method: 'post', contentType: 'application/json', headers: auth, muteHttpExceptions: true,
    payload: JSON.stringify({ name: 'tmp-extract ' + src.getName(), mimeType: target })
  });
  if (copy.getResponseCode() >= 300) fail_('convert', 'Google Диск не смог открыть файл: ' + copy.getContentText().slice(0, 200));
  var tmp = JSON.parse(copy.getContentText()).id;
  try {
    var res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + tmp + '/export?mimeType=text%2Fplain',
      { headers: auth, muteHttpExceptions: true });
    if (res.getResponseCode() >= 300) fail_('convert', 'Не удалось выгрузить текст файла');
    return res.getContentText('UTF-8');
  } finally {
    try { DriveApp.getFileById(tmp).setTrashed(true); } catch (x) {}
  }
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
  CacheService.getScriptCache().remove('admin_fails');
  Logger.log('Готово. Разверните веб-приложение и вставьте ссылку /exec в config.js сайта.');
}
