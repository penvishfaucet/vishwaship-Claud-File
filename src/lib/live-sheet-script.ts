/**
 * The Apps Script pasted once into the owner's Google Sheet (Extensions → Apps Script). setup() makes the tabs and the
 * two triggers: an edit is sent to the website at once, and every 5 minutes the sheet takes over what changed there.
 * Rows are inserted / deleted one by one instead of rewriting a tab, so a person typing in a row is never moved to
 * another lead. A row with changes not yet saved is never overwritten. Tested with a fake sheet in live-sheet.test.ts.
 */
const CODE = String.raw`/**
 * Vishwaship Live Sheet. Keep this code private: it holds your secret key.
 * First time: choose "setup" above and press Run.
 * @OnlyCurrentDoc
 */
var URL_ = '__URL__';
var KEY_ = '__KEY__';
var TZ = 'Asia/Kolkata';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Vishwaship').addItem('Sync now', 'syncNow').addToUi();
}

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetTimeZone(TZ);
  PropertiesService.getDocumentProperties().deleteAllProperties();
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  sync_(true);
  ScriptApp.newTrigger('edited').forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger('syncTimer').timeBased().everyMinutes(5).create();
  ss.toast('Ready. The sheet now stays in sync with the website.', 'Vishwaship', 10);
}

function syncNow() { sync_(true); SpreadsheetApp.getActiveSpreadsheet().toast('Up to date', 'Vishwaship', 4); }
function syncTimer() { sync_(false); }

/** Runs on every edit by anyone who may edit the sheet. */
function edited(e) {
  var name = e && e.range ? e.range.getSheet().getName() : '';
  var meta = meta_();
  if (!meta || meta.tabs.indexOf(name) < 0) return;
  var lock = LockService.getDocumentLock();
  if (!lock.tryLock(25000)) return; // the 5 minute sync sends it
  try { push_(meta, [name]); } finally { SpreadsheetApp.flush(); lock.releaseLock(); }
}

function sync_(force) {
  var lock = LockService.getDocumentLock();
  if (!lock.tryLock(force ? 60000 : 1000)) return;
  try {
    var meta = meta_();
    if (meta) push_(meta, meta.tabs);
    var props = PropertiesService.getDocumentProperties();
    var d = call_({ op: 'pull', since: force ? '' : props.getProperty('fp') || '' });
    if (d.same) return;
    var m = { cols: d.cols.map(function (c) { return c.key; }), tabs: d.tabs.map(function (t) { return t.name; }) };
    var dressed = JSON.stringify([d.people, d.statuses, d.cols]);
    var redress = force || props.getProperty('dress') !== dressed;
    props.setProperty('meta', JSON.stringify(m));
    summary_(d);
    d.tabs.forEach(function (t, i) { fill_(m, t, d, i, redress); });
    if (force) ['Sheet1', 'शीट1'].forEach(function (n) {
      var ss = SpreadsheetApp.getActiveSpreadsheet(), s = ss.getSheetByName(n);
      if (s && s.getLastRow() === 0) ss.deleteSheet(s);
    });
    props.setProperty('dress', dressed);
    props.setProperty('fp', d.fp);
  } finally { SpreadsheetApp.flush(); lock.releaseLock(); }
}

function meta_() {
  var s = PropertiesService.getDocumentProperties().getProperty('meta');
  return s ? JSON.parse(s) : null;
}

function call_(body) {
  var r = UrlFetchApp.fetch(URL_, { method: 'post', contentType: 'application/json', headers: { 'x-sheet-key': KEY_ }, payload: JSON.stringify(body), muteHttpExceptions: true });
  var j = null;
  try { j = JSON.parse(r.getContentText()); } catch (x) { j = null; }
  if (r.getResponseCode() !== 200 || !j) throw new Error(j && j.error && j.error.message ? j.error.message : 'The website did not answer (' + r.getResponseCode() + '). It is tried again by itself.');
  return j;
}

function text_(v) {
  // + 30 s: a sheet stores times as fractions, 11:00 may come back as 10:59:59.999
  if (v instanceof Date) return Utilities.formatDate(new Date(v.getTime() + 30000), TZ, 'yyyy-MM-dd HH:mm');
  return v === null || v === undefined ? '' : String(v).trim();
}

/** What a person changed in this row since the website last wrote it; null = nothing. */
function change_(meta, row) {
  var at = function (k) { return text_(row[meta.cols.indexOf(k)]); };
  var id = at('id'), was;
  if (!id) return null;
  try { was = JSON.parse(at('saved')); } catch (x) { return null; }
  var c = { id: id }, n = 0;
  if (at('owner') !== was[0]) { c.owner = at('owner'); n++; }
  if (at('follow') !== was[1]) { c.follow = at('follow'); n++; }
  if (at('status') !== was[2]) { c.status = at('status'); n++; }
  if (at('note')) { c.note = at('note'); n++; }
  return n ? c : null;
}

function read_(meta, sh) {
  var n = sh.getLastRow() - 1;
  return n > 0 ? sh.getRange(2, 1, n, meta.cols.length).getValues() : [];
}

/** Send the changed rows of these tabs, then put the website's answer in the sheet. */
function push_(meta, names) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), list = [];
  names.forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (sh) read_(meta, sh).forEach(function (row) { var c = change_(meta, row); if (c) list.push({ tab: name, c: c }); });
  });
  if (!list.length) return;
  var bad = 0;
  for (var i = 0; i < list.length; i += 50) {
    var part = list.slice(i, i + 50);
    var d = call_({ op: 'push', changes: part.map(function (x) { return x.c; }) });
    var msg = {};
    d.errors.forEach(function (e) { msg[e.id] = e.message; bad++; });
    var from = {};
    part.forEach(function (x) { from[x.c.id] = x; });
    d.rows.forEach(function (r) { if (from[r.id]) place_(meta, from[r.id], r, msg[r.id] || ''); });
  }
  ss.toast(bad ? bad + ' not saved - see the Message column' : 'Saved on the website', 'Vishwaship', 4);
}

/** One row after saving: updated where it is, or moved to the top of its new tab. */
function place_(meta, was, r, message) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(was.tab);
  var cells = r.cells.slice();
  cells[meta.cols.indexOf('sync')] = message ? 'NOT SAVED: ' + message : '';
  var rows = read_(meta, sh), idc = meta.cols.indexOf('id'), at = -1;
  for (var i = 0; i < rows.length; i++) if (text_(rows[i][idc]) === r.id) { at = i; break; }
  if (at >= 0) {
    // typed again while it was being saved: leave it, the next sync sends it
    if (JSON.stringify(change_(meta, rows[at])) !== JSON.stringify(was.c)) return;
    if (r.tab === was.tab) { sh.getRange(at + 2, 1, 1, cells.length).setValues([cells]); return; }
    remove_(sh, [at + 2]);
  }
  var to = ss.getSheetByName(r.tab);
  if (to) insert_(to, [cells]);
}

function remove_(sh, rowNos) {
  if (sh.getMaxRows() - rowNos.length < 3) sh.insertRowsAfter(sh.getMaxRows(), 20); // a sheet must keep one free row
  rowNos.sort(function (a, b) { return b - a; });
  for (var i = 0; i < rowNos.length;) {
    var n = 1;
    while (i + n < rowNos.length && rowNos[i + n] === rowNos[i] - n) n++;
    sh.deleteRows(rowNos[i] - n + 1, n);
    i += n;
  }
}
function insert_(sh, rows) {
  if (!rows.length) return;
  sh.insertRowsBefore(2, rows.length);
  var r = sh.getRange(2, 1, rows.length, rows[0].length);
  r.setBackground(null).setFontColor('#111827').setFontWeight('normal');
  look_(sh, rows.length);
  r.setValues(rows);
}
/** Number formats and lists for the first n rows, taken from the tab's saved look. */
function look_(sh, n) {
  var p = JSON.parse(PropertiesService.getDocumentProperties().getProperty('look') || '{}');
  if (!p.cols) return;
  var account = p.account.indexOf(sh.getName()) >= 0;
  p.cols.forEach(function (k, i) {
    var r = sh.getRange(2, i + 1, n, 1);
    if (k === 'follow' || k === 'came' || k === 'rechargeOn') r.setNumberFormat('dd mmm yyyy, hh:mm am/pm');
    else if (k === 'calls' || k === 'recharge') r.setNumberFormat('#,##0');
    else r.setNumberFormat('@');
    r.clearDataValidations();
    if (k === 'owner' && p.people.length) r.setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(p.people, true).setAllowInvalid(false).build());
    if (k === 'status' && !account) r.setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(p.statuses, true).setAllowInvalid(false).build());
    if (k === 'follow') r.setDataValidation(SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).build());
  });
}

function fill_(meta, t, d, index, redress) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(t.name), W = d.cols.length;
  var fresh = !sh;
  if (fresh) sh = ss.insertSheet(t.name, index + 1);
  if (sh.getMaxColumns() < W) sh.insertColumnsAfter(sh.getMaxColumns(), W - sh.getMaxColumns());
  if (index === 0 || !d.lookSaved) {
    d.lookSaved = true;
    PropertiesService.getDocumentProperties().setProperty('look', JSON.stringify({ cols: meta.cols, people: d.people, statuses: d.statuses, account: d.tabs.filter(function (x) { return x.account; }).map(function (x) { return x.name; }) }));
  }
  var idc = meta.cols.indexOf('id'), savedc = meta.cols.indexOf('saved');
  var want = {};
  t.rows.forEach(function (r) { want[r[idc]] = r; });
  var rows = read_(meta, sh), seen = {}, gone = [];
  rows.forEach(function (row, i) {
    var id = text_(row[idc]);
    if (!id) return;
    if (change_(meta, row)) { seen[id] = true; return; } // not saved yet: keep what the person typed
    if (!want[id] || seen[id]) { gone.push(i + 2); return; }
    seen[id] = true;
    if (text_(row[savedc]) !== want[id][savedc]) sh.getRange(i + 2, 1, 1, W).setValues([want[id]]);
  });
  if (gone.length) remove_(sh, gone);
  insert_(sh, t.rows.filter(function (r) { return !seen[r[idc]]; }));
  if (fresh || redress) dress_(sh, t, d);
}

function dress_(sh, t, d) {
  var W = d.cols.length;
  sh.getRange(1, 1, 1, W).setValues([d.cols.map(function (c) { return c.head; })]).setFontWeight('bold').setFontColor('#FFFFFF').setBackground('#051C46');
  sh.setFrozenRows(1);
  sh.setTabColor(t.color);
  var n = sh.getLastRow() - 1;
  if (n > 0) look_(sh, n);
  sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).forEach(function (p) { p.remove(); });
  var open = [];
  d.cols.forEach(function (c, i) {
    sh.setColumnWidth(i + 1, c.width);
    if (c.hidden) sh.hideColumns(i + 1);
    if (c.edit && !(t.account && c.key === 'status')) {
      sh.getRange(1, i + 1).setBackground('#C2570C');
      open.push(sh.getRange(2, i + 1, Math.max(1, sh.getMaxRows() - 1), 1));
    }
  });
  // others can change only the orange columns
  var p = sh.protect().setDescription('Vishwaship: change only the orange columns');
  p.setUnprotectedRanges(open);
  p.removeEditors(p.getEditors());
  if (p.canDomainEdit()) p.setDomainEdit(false);
}

function summary_(d) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(d.summaryTab), W = d.summary[0].length;
  if (!sh) sh = ss.insertSheet(d.summaryTab, 0);
  sh.clear();
  if (sh.getMaxRows() < d.summary.length + 2) sh.insertRowsAfter(sh.getMaxRows(), d.summary.length + 2 - sh.getMaxRows());
  sh.getRange(1, 1, d.summary.length, W).setValues(d.summary);
  sh.getRange(1, 1).setFontSize(16).setFontWeight('bold').setFontColor('#051C46');
  sh.getRange(2, 1).setValue('Last change taken over: ' + Utilities.formatDate(new Date(), TZ, 'dd MMM yyyy, hh:mm a'));
  d.summary.forEach(function (r, i) {
    var w = r[0] === 'Where they are now' ? 2 : r[0] === 'Salesman' ? W : 0;
    if (w) sh.getRange(i + 1, 1, 1, w).setBackground('#051C46').setFontColor('#FFFFFF').setFontWeight('bold').setWrap(true);
  });
  sh.setColumnWidth(1, 260);
}
`;

/** The script with this site's address and the owner's key in it. */
export function liveSheetScript(origin: string, key: string) {
  if (!/^https?:\/\/[a-z0-9.:-]+$/i.test(origin) || !/^vsls_[0-9a-f]{48}$/.test(key)) throw new Error("Bad address or key");
  return CODE.replace("__URL__", `${origin}/api/sales360/live-sheet/`).replace("__KEY__", key);
}
