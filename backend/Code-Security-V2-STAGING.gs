// ============================================
//  OVERBOOST COMPUTER - Google Apps Script API
//  Version 18 - แก้ CanViewReport ให้หาคอลัมน์ตามชื่อหัวตาราง ไม่ยึดตำแหน่งตายตัว
// ============================================

// STAGING-ONLY SAFETY CONFIGURATION. This build is intentionally blocked from Production.
// Set Script Properties in the TEST Apps Script project:
//   OVB_ENVIRONMENT = TEST
//   OVB_TEST_SHEET_ID = <ID of the copied test spreadsheet>
const OVB_PRODUCTION_SHEET_ID_BLOCKLIST_ = [];

function getSpreadsheet() {
  var props = PropertiesService.getScriptProperties();
  var environment = String(props.getProperty('OVB_ENVIRONMENT') || '').trim();
  var sheetId = String(props.getProperty('OVB_TEST_SHEET_ID') || '').trim();
  var productionSheetId = String(props.getProperty('OVB_PRODUCTION_SHEET_ID_BLOCK') || '').trim();
  if (environment !== 'TEST') {
    throw new Error('STAGING_ONLY: Set OVB_ENVIRONMENT=TEST in Script Properties.');
  }
  if (!sheetId) {
    throw new Error('STAGING_ONLY: Set OVB_TEST_SHEET_ID to the copied test spreadsheet ID.');
  }
  if (!productionSheetId) throw new Error('STAGING_ONLY: Set OVB_PRODUCTION_SHEET_ID_BLOCK in Script Properties.');
  if (sheetId === productionSheetId || OVB_PRODUCTION_SHEET_ID_BLOCKLIST_.indexOf(sheetId) >= 0) {
    throw new Error('BLOCKED: Production spreadsheet ID is not allowed in the staging build.');
  }
  return SpreadsheetApp.openById(sheetId);
}


// ===== MAIN ROUTER - ทุกอย่างผ่าน GET =====
// 🚀 แคชผลลัพธ์ไว้สั้นๆ (server-side) กันอ่านทั้งชีตซ้ำๆ ถี่ๆ จากหลายเครื่องพร้อมกัน
// ตัวการหลักที่ทำให้ระบบช้า/ต่อไม่ติดบ่อยๆ คือการอ่านทั้งชีตใหม่ทุกครั้งที่มีคนเรียก แม้จะเป็นคำขอซ้ำๆ ในช่วงเวลาสั้นๆ ก็ตาม
function getCached(key, ttlSeconds, computeFn) {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(key);
  if (cached) {
    try { return JSON.parse(cached); } catch(e) { /* แคชเสีย ไปคำนวณใหม่ */ }
  }
  const result = computeFn();
  try {
    cache.put(key, JSON.stringify(result), ttlSeconds);
  } catch(e) { /* ข้อมูลใหญ่เกิน 100KB ต่อ key ของ CacheService ก็แค่ข้ามการแคช ไม่กระทบผลลัพธ์ */ }
  return result;
}

// SECURITY: GET is deliberately disabled. All API operations (including login) must use POST.
// This prevents credentials or session tokens from being sent in URL query strings.
function doGet(e) {
  return jsonResponse({ ok: false, error: 'GET_DISABLED_USE_POST' });
}

// ===== GET PRODUCTS =====
function getProducts() {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName('Products');
  if (!sheet) return { error: 'Products sheet not found' };

  const rows = sheet.getDataRange().getValues();
  if (rows.length <= 1) return { ok: true, products: [] };

  const headers = rows[0];
  const idIdx    = headers.indexOf('ProductID');
  const nameIdx  = headers.indexOf('ProductName');
  const catIdx   = headers.indexOf('CategoryID');
  const p1Idx    = headers.indexOf('ราคาขาย');
  const p2Idx    = headers.indexOf('ราคาส่ง 1 ชิ้น');
  const p3Idx    = headers.indexOf('ราคาส่ง 2 ชิ้นขึ้นไป');
  const detIdx   = headers.indexOf('Detail');
  const stIdx    = headers.indexOf('Stock');
  const imgIdx   = headers.indexOf('ImageURL');
  const notIdx   = headers.indexOf('Notice');
  const refIdx   = headers.indexOf('RefURL');
  const costIdx  = headers.indexOf('ราคาทุน');

  const products = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[idIdx]) continue;
    products.push({
      id:              String(r[idIdx]   || ''),
      name:            String(r[nameIdx] || ''),
      catId:           String(r[catIdx]  || ''),
      priceRetail:     Number(r[p1Idx]   || 0),
      priceWholesale1: Number(r[p2Idx]   || 0),
      priceWholesale2: Number(r[p3Idx]   || 0),
      costPrice:       costIdx >= 0 ? Number(r[costIdx] || 0) : 0,
      detail:          String(r[detIdx]  || ''),
      stock:           Number(r[stIdx]   || 0),
      imageUrl:        String(r[imgIdx]  || ''),
      refUrl:          refIdx >= 0 ? String(r[refIdx] || '') : '',
      notice:          String(r[notIdx]  || ''),
    });
  }
  return { ok: true, products };
}

// ===== SECURITY V2: PASSWORD HASH + SERVER SESSION =====
const OVB_SESSION_TTL_SECONDS = 21600; // 6 hours (CacheService maximum TTL)
const OVB_PASSWORD_ITERATIONS = 12000;

function authProperties_() {
  return PropertiesService.getScriptProperties();
}

function ensureAuthPepper_() {
  var props = authProperties_();
  var pepper = props.getProperty('OVB_AUTH_PEPPER');
  if (!pepper) throw new Error('AUTH_NOT_INITIALIZED: run migrateUserPasswordsToHash() from the Apps Script editor first.');
  return pepper;
}

function constantTimeEquals_(a, b) {
  a = String(a || ''); b = String(b || '');
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function hashPassword_(password, salt) {
  var pepper = ensureAuthPepper_();
  var value = String(salt) + '\\u0000' + String(password);
  for (var i = 0; i < OVB_PASSWORD_ITERATIONS; i++) {
    value = Utilities.base64Encode(Utilities.computeHmacSha256Signature(value, pepper));
  }
  return value;
}

function makeSalt_() {
  return Utilities.getUuid() + Utilities.getUuid();
}

function getUsersSheet_() {
  var sheet = getSpreadsheet().getSheetByName('Users');
  if (!sheet) throw new Error('Users sheet not found');
  return sheet;
}

function getHeaderMap_(sheet) {
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var map = {};
  headers.forEach(function(h, i) { map[String(h).trim()] = i; });
  return map;
}

function ensureSecurityColumns_(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  ['PasswordHash', 'PasswordSalt', 'Active'].forEach(function(name) {
    if (headers.indexOf(name) < 0) {
      lastCol++;
      sheet.getRange(1, lastCol).setValue(name);
      headers.push(name);
    }
  });
  return getHeaderMap_(sheet);
}

// Run this ONCE manually from Apps Script editor before deploying Security V2.
// It converts existing Users!Password values into salted hashes, then clears plaintext passwords.
function migrateUserPasswordsToHash() {
  var props = authProperties_();
  if (!props.getProperty('OVB_AUTH_PEPPER')) props.setProperty('OVB_AUTH_PEPPER', makeSalt_() + makeSalt_());
  var sheet = getUsersSheet_();
  var map = ensureSecurityColumns_(sheet);
  var rows = sheet.getDataRange().getValues();
  var passwordCol = map.Password !== undefined ? map.Password : 1;
  var hashCol = map.PasswordHash, saltCol = map.PasswordSalt, activeCol = map.Active;
  var migrated = 0, skipped = 0;
  for (var r = 1; r < rows.length; r++) {
    var username = String(rows[r][map.Username !== undefined ? map.Username : 0] || '').trim();
    if (!username) continue;
    var existingHash = String(rows[r][hashCol] || '');
    var plaintext = String(rows[r][passwordCol] || '');
    if (!existingHash && plaintext) {
      var salt = makeSalt_();
      var hash = hashPassword_(plaintext.trim(), salt);
      sheet.getRange(r + 1, hashCol + 1).setValue(hash);
      sheet.getRange(r + 1, saltCol + 1).setValue(salt);
      sheet.getRange(r + 1, passwordCol + 1).clearContent();
      if (rows[r][activeCol] === '' || rows[r][activeCol] === null || typeof rows[r][activeCol] === 'undefined') sheet.getRange(r + 1, activeCol + 1).setValue(true);
      migrated++;
    } else if (existingHash) {
      if (rows[r][activeCol] === '' || rows[r][activeCol] === null || typeof rows[r][activeCol] === 'undefined') sheet.getRange(r + 1, activeCol + 1).setValue(true);
      if (plaintext) sheet.getRange(r + 1, passwordCol + 1).clearContent();
      skipped++;
    } else {
      skipped++;
    }
  }
  Logger.log('Password migration: migrated=' + migrated + ', skipped=' + skipped);
  return { ok: true, migrated: migrated, skipped: skipped, message: 'Password migration completed. Plaintext Password cells were cleared where hashes were created.' };
}

// Use from the Apps Script editor to set/reset one account password.
// Example temporary runner: setUserPassword('admin', 'YOUR_NEW_LONG_PASSWORD'); then delete the runner.
function setUserPassword(username, newPassword) {
  if (!username || !newPassword || String(newPassword).length < 10) throw new Error('Username required; password must be at least 10 characters.');
  if (!authProperties_().getProperty('OVB_AUTH_PEPPER')) authProperties_().setProperty('OVB_AUTH_PEPPER', makeSalt_() + makeSalt_());
  var sheet = getUsersSheet_();
  var map = ensureSecurityColumns_(sheet);
  var rows = sheet.getDataRange().getValues();
  var uCol = map.Username !== undefined ? map.Username : 0;
  var pCol = map.Password !== undefined ? map.Password : 1;
  for (var r = 1; r < rows.length; r++) {
    if (String(rows[r][uCol] || '').trim().toLowerCase() === String(username).trim().toLowerCase()) {
      var salt = makeSalt_();
      sheet.getRange(r + 1, map.PasswordHash + 1).setValue(hashPassword_(String(newPassword), salt));
      sheet.getRange(r + 1, map.PasswordSalt + 1).setValue(salt);
      sheet.getRange(r + 1, pCol + 1).clearContent();
      sheet.getRange(r + 1, map.Active + 1).setValue(true);
      return { ok: true, username: String(username), message: 'Password updated.' };
    }
  }
  throw new Error('User not found: ' + username);
}

function setUserActive(username, isActive) {
  var sheet = getUsersSheet_();
  var map = ensureSecurityColumns_(sheet);
  var rows = sheet.getDataRange().getValues();
  var uCol = map.Username !== undefined ? map.Username : 0;
  for (var r = 1; r < rows.length; r++) {
    if (String(rows[r][uCol] || '').trim().toLowerCase() === String(username).trim().toLowerCase()) {
      sheet.getRange(r + 1, map.Active + 1).setValue(!!isActive);
      return { ok: true, username: String(username), active: !!isActive };
    }
  }
  throw new Error('User not found: ' + username);
}

function newSessionToken_() {
  return makeSalt_() + makeSalt_();
}

function sessionCacheKey_(token) {
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(token));
  return 'ovb_session_' + Utilities.base64EncodeWebSafe(digest).replace(/=+$/g, '');
}

function createSession_(user) {
  var token = newSessionToken_();
  var session = {
    username: user.username,
    role: user.role,
    name: user.name,
    canViewReport: !!user.canViewReport,
    credentialHash: String(user.credentialHash || ''),
    expiresAt: Date.now() + OVB_SESSION_TTL_SECONDS * 1000
  };
  CacheService.getScriptCache().put(sessionCacheKey_(token), JSON.stringify(session), OVB_SESSION_TTL_SECONDS);
  return { ok: true, token: token, expiresAt: session.expiresAt, user: {
    username: session.username, role: session.role, name: session.name, canViewReport: session.canViewReport
  } };
}

function getSession_(token) {
  if (!token || String(token).length < 40 || String(token).length > 256) return null;
  var raw = CacheService.getScriptCache().get(sessionCacheKey_(token));
  if (!raw) return null;
  try {
    var session = JSON.parse(raw);
    if (!session || !session.username || Number(session.expiresAt) < Date.now()) return null;
    // Re-check account status, password hash and role against the Users sheet on every API call.
    // This makes disabling an account or resetting its password revoke existing sessions immediately.
    var sheet = getUsersSheet_();
    var map = getHeaderMap_(sheet);
    var rows = sheet.getDataRange().getValues();
    var uCol = map.Username !== undefined ? map.Username : 0;
    var row = null;
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][uCol] || '').trim().toLowerCase() === String(session.username).toLowerCase()) { row = rows[i]; break; }
    }
    if (!row) { CacheService.getScriptCache().remove(sessionCacheKey_(token)); return null; }
    if (map.Active !== undefined && String(row[map.Active]).toUpperCase() === 'FALSE') { CacheService.getScriptCache().remove(sessionCacheKey_(token)); return null; }
    var liveHash = map.PasswordHash !== undefined ? String(row[map.PasswordHash] || '') : '';
    if (!liveHash || !constantTimeEquals_(liveHash, String(session.credentialHash || ''))) { CacheService.getScriptCache().remove(sessionCacheKey_(token)); return null; }
    session.role = String(row[map.Role !== undefined ? map.Role : 2] || 'staff').toLowerCase();
    session.name = String(row[map.Name !== undefined ? map.Name : 3] || session.username);
    session.canViewReport = map.CanViewReport !== undefined && String(row[map.CanViewReport] || '').toUpperCase() === 'TRUE';
    return session;
  } catch (e) { return null; }
}

function login(username, password) {
  if (!username || !password) return { ok: false, error: 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน' };
  var normalized = String(username).trim().toLowerCase();
  var failKey = 'ovb_login_fail_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, normalized)).slice(0, 32);
  var cache = CacheService.getScriptCache();
  var globalAttempts = Number(cache.get('ovb_login_global_attempts') || 0);
  if (globalAttempts >= 120) return { ok: false, error: 'มีการเข้าสู่ระบบถี่เกินไป กรุณารอ 1 นาที' };
  cache.put('ovb_login_global_attempts', String(globalAttempts + 1), 60);
  var fails = Number(cache.get(failKey) || 0);
  if (fails >= 8) return { ok: false, error: 'พยายามเข้าสู่ระบบหลายครั้งเกินไป กรุณารอ 15 นาที' };
  var sheet = getUsersSheet_();
  var map = getHeaderMap_(sheet);
  var rows = sheet.getDataRange().getValues();
  var uCol = map.Username !== undefined ? map.Username : 0;
  if (map.PasswordHash === undefined || map.PasswordSalt === undefined) return { ok: false, error: 'ระบบยังไม่ได้ย้ายรหัสผ่าน กรุณาติดต่อผู้ดูแลระบบ' };
  for (var r = 1; r < rows.length; r++) {
    var userName = String(rows[r][uCol] || '').trim();
    if (userName.toLowerCase() !== normalized) continue;
    if (map.Active !== undefined && String(rows[r][map.Active]).toUpperCase() === 'FALSE') break;
    var storedHash = String(rows[r][map.PasswordHash] || '');
    var salt = String(rows[r][map.PasswordSalt] || '');
    if (!storedHash || !salt) break;
    var inputHash = hashPassword_(String(password).trim(), salt);
    if (constantTimeEquals_(storedHash, inputHash)) {
      cache.remove(failKey);
      var roleCol = map.Role !== undefined ? map.Role : 2;
      var nameCol = map.Name !== undefined ? map.Name : 3;
      var reportCol = map.CanViewReport;
      return createSession_({ username: userName,
        role: String(rows[r][roleCol] || 'staff').toLowerCase(),
        name: String(rows[r][nameCol] || userName),
        canViewReport: reportCol !== undefined && String(rows[r][reportCol] || '').toUpperCase() === 'TRUE',
        credentialHash: storedHash
      });
    }
    break;
  }
  cache.put(failKey, String(fails + 1), 900);
  return { ok: false, error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
}

// ===== ADD SALE + ตัด STOCK =====
function addSale(data) {
  const ss = getSpreadsheet();
  const prodSheet = ss.getSheetByName('Products');
  const salesSheet = ss.getSheetByName('Sales');
  if (!salesSheet) return { ok:false, error:'Sales sheet not found' };
  if (!prodSheet || !data.items || !Array.isArray(data.items)) return { ok:false, error:'Product/items data missing' };
  if (!data.internalRepair && data.confirmStock !== true) return { ok:false, error:'ต้องยืนยัน Stock ก่อนบันทึกการขาย' };

  const rows = prodSheet.getDataRange().getValues();
  const headers = rows[0] || [];
  const idCol = headers.indexOf('ProductID'), stockCol = headers.indexOf('Stock');
  if (idCol < 0 || stockCol < 0) return { ok:false, error:'Products headers missing' };
  const idToRow = {};
  for (let i=1;i<rows.length;i++) if (rows[i][idCol]) idToRow[String(rows[i][idCol])] = i;
  // Validate all IDs, source and quantities before mutating any stock.
  const validated = [];
  for (const item of data.items) {
    const idx = idToRow[String(item.id)];
    if (idx === undefined) return { ok:false, error:'ไม่พบ ProductID: '+item.id };
    const pid = String(rows[idx][idCol]);
    const source = pid.includes('(BNN)') ? 'BNN' : (pid.includes('(อัลฟ่า)') || pid.includes('(ALPHA)') ? 'ALPHA' : 'UNKNOWN');
    if (!data.internalRepair && source !== 'UNKNOWN' && String(item.stockSource||'') !== source) return { ok:false, error:'Stock ไม่ตรงกับ ProductID: '+pid };
    const qty = Number(item.qty||0);
    if (!Number.isFinite(qty) || qty <= 0) return { ok:false, error:'จำนวนสินค้าไม่ถูกต้อง: '+pid };
    const cur = Number(rows[idx][stockCol])||0;
    if (!data.internalRepair && cur < qty) return { ok:false, error:'Stock ไม่พอ: '+pid+' (เหลือ '+cur+')' };
    validated.push({idx,cur,qty,pid});
  }
  // Lock the mutation to reduce concurrent double-sales risk.
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    validated.forEach(v => prodSheet.getRange(v.idx+1,stockCol+1).setValue(Math.max(0,v.cur-v.qty)));
    let saleHeaders = salesSheet.getLastRow() ? salesSheet.getRange(1,1,1,salesSheet.getLastColumn()).getValues()[0] : [];
    if (!saleHeaders.length) {
      saleHeaders = ['SaleID','Time','Seller','SellerName','Customer','Phone','Note','Items','Total','Status','InvoiceNumber'];
      salesSheet.getRange(1,1,1,saleHeaders.length).setValues([saleHeaders]);
    }
    let invoiceCol = saleHeaders.indexOf('InvoiceNumber');
    if (invoiceCol < 0) { invoiceCol = saleHeaders.length; salesSheet.getRange(1,invoiceCol+1).setValue('InvoiceNumber'); }
    let snCol = saleHeaders.indexOf('SerialNumbers');
    if (snCol < 0) { snCol = salesSheet.getLastColumn(); salesSheet.getRange(1,snCol+1).setValue('SerialNumbers'); }
    const invoice = String(data.invoiceNumber || ('OVB-'+Utilities.formatDate(new Date(),'Asia/Bangkok','yyMMdd-HHmmss')));
    const itemsJson = JSON.stringify(data.items||[]);
    const serials = (data.items||[]).map(it => `${it.name||it.id}: ${(it.serials||[]).join(', ')}`).join('\n');
    const row = new Array(Math.max(saleHeaders.length,invoiceCol+1,snCol+1)).fill('');
    const base = [String(data.id||Date.now()),String(data.time||new Date().toISOString()),String(data.seller||''),String(data.sellerName||''),String(data.customer||''),String(data.phone||''),String(data.note||''),itemsJson,Number(data.total||0),''];
    base.forEach((v,i)=>row[i]=v); row[invoiceCol]=invoice; row[snCol]=serials;
    salesSheet.appendRow(row);
    CacheService.getScriptCache().removeAll(['cache_products','cache_sales__']);
    return { ok:true, message:'Sale recorded & stock updated', invoiceNumber:invoice };
  } finally { lock.releaseLock(); }
}

// ===== GET SALES =====
function getSales(date, seller) {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName('Sales');
  if (!sheet || sheet.getLastRow() <= 1) return { ok: true, sales: [] };

  const rows = sheet.getDataRange().getValues();
  const headers = rows[0];
  const sales = [];

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[0]) continue;
    const obj = {};
    headers.forEach((h, idx) => obj[h] = r[idx]);

    // Filter by date
    const timeStr = String(obj['Time'] || '');
    if (date && !timeStr.startsWith(date)) continue;
    // Filter by seller
    if (seller && String(obj['Seller']) !== seller) continue;

    let items = [];
    try { items = JSON.parse(obj['Items'] || '[]'); } catch(e) {}

    sales.push({
      id:         String(obj['SaleID']     || ''),
      time:       timeStr,
      seller:     String(obj['Seller']     || ''),
      sellerName: String(obj['SellerName'] || ''),
      customer:   String(obj['Customer']   || ''),
      phone:      String(obj['Phone']      || ''),
      note:       String(obj['Note']       || ''),
      items:      items,
      total:      Number(obj['Total']      || 0),
      status:     String(obj['Status']     || ''),
    });
  }

  return { ok: true, sales };
}

// ===== GET REPAIRS (สำหรับค้นหา/แก้ไขบิลซ่อมเดิม) =====
function getRepairs() {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName('Repairs');
  if (!sheet || sheet.getLastRow() <= 1) return { ok: true, repairs: [] };

  const rows = sheet.getDataRange().getValues();
  const headers = rows[0];
  const idIdx     = headers.indexOf('รหัสซ่อม');
  const dateIdx   = headers.indexOf('วันที่รับซ่อม');
  const custIdx   = headers.indexOf('ชื่อลูกค้า');
  const phoneIdx  = headers.indexOf('เบอร์โทร');
  const itemIdx   = headers.indexOf('สินค้า');
  const symIdx    = headers.indexOf('อาการเสีย');
  const accIdx    = headers.indexOf('สิ่งที่นำมาด้วย');
  const estIdx    = headers.indexOf('ราคาประเมินแจ้งซ่อม');
  const paidIdx   = headers.indexOf('ยอดชำระ');
  const addrIdx   = headers.indexOf('ที่อยู่ส่งกลับ');
  const remIdx    = headers.indexOf('Remark');
  const sellerIdx = headers.indexOf('พนักงาน');
  const statusIdx = headers.indexOf('สถานะงาน');
  const partsJsonIdx = headers.indexOf('อะไหล่(JSON)');
  const laborIdx = headers.indexOf('ค่าแรง');
  const linkedSaleIdx = headers.indexOf('บิลขายอะไหล่อ้างอิง');

  const repairs = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[idIdx]) continue;
    repairs.push({
      id:       String(r[idIdx]     || ''),
      date:     String(r[dateIdx]   || ''),
      cust:     String(r[custIdx]   || ''),
      phone:    String(r[phoneIdx]  || ''),
      item:     String(r[itemIdx]   || ''),
      symptom:  String(r[symIdx]    || ''),
      acc:      String(r[accIdx]    || ''),
      estimate: String(r[estIdx]    || ''),
      paid:     String(r[paidIdx]   || ''),
      address:  String(r[addrIdx]   || ''),
      remark:   String(r[remIdx]    || ''),
      seller:   String(r[sellerIdx] || ''),
      status:   String(r[statusIdx >= 0 ? statusIdx : 12] || ''), // ถ้าหา header ไม่เจอ (แถวเก่ายังไม่เคยแก้ไข) ให้ fallback อ่านตำแหน่งคอลัมน์ที่ 13 ตรงๆ แทน
      partsJson:    String(r[partsJsonIdx >= 0 ? partsJsonIdx : 13] || '[]'),
      labor:        String(r[laborIdx >= 0 ? laborIdx : 14] || ''),
      linkedSaleId: String(r[linkedSaleIdx >= 0 ? linkedSaleIdx : 15] || ''),
    });
  }
  return { ok: true, repairs };
}

// ===== GET CLAIMS (สำหรับค้นหาบิลเคลมจากทุกเครื่อง) =====
function getClaims() {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName('Claims');
  if (!sheet || sheet.getLastRow() <= 1) return { ok: true, claims: [] };

  // โครงสร้างแถวตอนบันทึกจาก saveClaim:
  // [id, date, cust, phone, item, sn, buyDate, symptom, remark, seller, status]
  const rows = sheet.getDataRange().getValues();
  const claims = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[0]) continue;
    claims.push({
      id:      String(r[0] || ''),
      date:    String(r[1] || ''),
      cust:    String(r[2] || ''),
      phone:   String(r[3] || ''),
      item:    String(r[4] || ''),
      sn:      String(r[5] || ''),
      buyDate: String(r[6] || ''),
      symptom: String(r[7] || ''),
      remark:  String(r[8] || ''),
      seller:  String(r[9] || ''),
      status:  String(r[10] || ''),
    });
  }
  return { ok: true, claims };
}

// ===== GET DEPOSITS (สำหรับรายงานมัดจำ) =====
function getDeposits() {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName('Deposits');
  if (!sheet || sheet.getLastRow() <= 1) return { ok: true, deposits: [] };

  // โครงสร้างแถวตอนบันทึกจาก saveDeposit:
  // [id, date, cust, phone, items, total, deposit, balance, seller, status, itemsJson]
  const rows = sheet.getDataRange().getValues();
  const deposits = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[0]) continue;
    deposits.push({
      id:        String(r[0] || ''),
      date:      String(r[1] || ''),
      cust:      String(r[2] || ''),
      phone:     String(r[3] || ''),
      items:     String(r[4] || ''),
      total:     Number(r[5] || 0),
      deposit:   Number(r[6] || 0),
      balance:   Number(r[7] || 0),
      seller:    String(r[8] || ''),
      status:    String(r[9] || ''),
      itemsJson: String(r[10] || '[]'),
    });
  }
  return { ok: true, deposits };
}

// ===== GET WARRANTY LINKS (สำหรับเมนู "เช็คประกัน Online") =====
// อ่านจากชีตชื่อ "WarrantyLinks" คอลัมน์ A = URL, B = ชื่อที่ต้องการให้แสดง (ไม่ใส่ก็ได้), C = ลิงก์โลโก้ (ไม่ใส่ก็ได้)
function getWarrantyLinks() {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName('WarrantyLinks');
  if (!sheet || sheet.getLastRow() <= 1) return { ok: true, links: [] };

  const rows = sheet.getDataRange().getValues();
  const links = [];
  for (let i = 1; i < rows.length; i++) {
    const url = String(rows[i][0] || '').trim();
    const label = String(rows[i][1] || '').trim();
    const logoUrl = String(rows[i][2] || '').trim();
    if (url) links.push({ url, label, logoUrl });
  }
  return { ok: true, links };
}

// Discount requests are scoped to the authenticated requester; admins may inspect any request.
function pollDiscountRequestForUser_(reqId, auth) {
  if (!reqId) return { status: 'pending' };
  var sheet = getDiscountSheet_(), rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(reqId)) {
      if (auth.role !== 'admin' && String(rows[i][2]) !== String(auth.username)) return { status: 'denied' };
      return { status: String(rows[i][6] || 'pending') };
    }
  }
  return { status: 'pending' };
}

function cancelDiscountRequestForUser_(reqId, auth) {
  if (!reqId) return { ok: false };
  var sheet = getDiscountSheet_(), rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(reqId)) {
      if (auth.role !== 'admin' && String(rows[i][2]) !== String(auth.username)) return { ok: false, error: 'FORBIDDEN' };
      if (String(rows[i][6]) !== 'pending') return { ok: false, error: 'Request already processed' };
      sheet.getRange(i + 1, 7).setValue('cancelled');
      return { ok: true };
    }
  }
  return { ok: false };
}

// ===== GET USERS =====
// ============================================================
//  💰 ระบบขออนุมัติส่วนลด (staff ขอ → admin เห็นแจ้งเตือน → อนุมัติ/ปฏิเสธ)
//  เก็บไว้ในชีต "DiscountRequests" (สร้างอัตโนมัติถ้ายังไม่มี)
// ============================================================
function getDiscountSheet_() {
  const ss = getSpreadsheet();
  let sheet = ss.getSheetByName('DiscountRequests');
  if (!sheet) sheet = ss.insertSheet('DiscountRequests');
  sheet.getRange(1, 1, 1, 7).setValues([[
    'ReqID', 'Date', 'Username', 'SellerName', 'Amount', 'Total', 'Status'
  ]]); // เขียนหัวคอลัมน์ใหม่ทุกครั้งกันหัวตารางเพี้ยน (เหมือนชีตอื่นๆ ในระบบนี้)
  return sheet;
}

function submitDiscountRequest(seller, username, amount, total) {
  const sheet = getDiscountSheet_();
  const reqId = 'REQ' + Date.now();
  sheet.appendRow([reqId, new Date().toISOString(), username || '-', seller || '-', Number(amount) || 0, Number(total) || 0, 'pending']);
  return { ok: true, reqId: reqId };
}

function pollDiscountRequest(reqId) {
  if (!reqId) return { status: 'pending' };
  const sheet = getDiscountSheet_();
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(reqId)) {
      return { status: String(rows[i][6] || 'pending') };
    }
  }
  return { status: 'pending' };
}

function cancelDiscountRequest(reqId) {
  if (!reqId) return { ok: false };
  const sheet = getDiscountSheet_();
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(reqId)) {
      sheet.getRange(i + 1, 7).setValue('cancelled');
      return { ok: true };
    }
  }
  return { ok: false };
}

function getPendingDiscounts() {
  const sheet = getDiscountSheet_();
  if (sheet.getLastRow() <= 1) return { requests: [] };
  const rows = sheet.getDataRange().getValues();
  const requests = [];
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][6]) === 'pending') {
      requests.push({
        reqId:      String(rows[i][0]),
        username:   String(rows[i][2] || ''),
        sellerName: String(rows[i][3] || ''),
        amount:     Number(rows[i][4] || 0),
        total:      Number(rows[i][5] || 0),
      });
    }
  }
  return { requests: requests };
}

function respondDiscount(reqId, status) {
  if (!reqId || !status) return { ok: false, error: 'Missing reqId or status' };
  const sheet = getDiscountSheet_();
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(reqId)) {
      sheet.getRange(i + 1, 7).setValue(status);
      return { ok: true };
    }
  }
  return { ok: false, error: 'Request not found' };
}

function getUsers() {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName('Users');
  if (!sheet) return { ok: true, users: [] };

  const rows = sheet.getDataRange().getValues();
  const users = [];
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][0]) {
      users.push({
        username: String(rows[i][0]),
        role:     String(rows[i][2]),
        name:     String(rows[i][3]),
      });
    }
  }
  return { ok: true, users };
}

// ===== ยกเลิกบิลขาย (คืนสต็อกสินค้า + ตั้งสถานะยกเลิก) =====
function cancelSaleAction(saleId, auth) {
  const ss = getSpreadsheet();
  const salesSheet = ss.getSheetByName('Sales');
  if (!salesSheet) return { status: 'error', message: 'Sales sheet not found' };

  const data = salesSheet.getDataRange().getValues();
  const headers = data[0];
  const idCol = headers.indexOf('SaleID');
  const itemsCol = headers.indexOf('Items');
  const sellerCol = headers.indexOf('Seller');
  let statusCol = headers.indexOf('Status');

  // เพิ่มคอลัมน์ Status อัตโนมัติถ้ายังไม่มี (เผื่อชีตเก่ายังไม่มีคอลัมน์นี้)
  if (statusCol === -1) {
    statusCol = headers.length;
    salesSheet.getRange(1, statusCol + 1).setValue('Status');
  }

  let targetRow = -1;
  let itemsJson = '[]';
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idCol]) === String(saleId)) {
      if (auth && auth.role !== 'admin' && (sellerCol < 0 || String(data[i][sellerCol]) !== String(auth.username))) {
        return { status: 'error', message: 'ไม่มีสิทธิ์ยกเลิกบิลของพนักงานคนอื่น' };
      }
      targetRow = i + 1;
      itemsJson = data[i][itemsCol] || '[]';
      break;
    }
  }
  if (targetRow === -1) return { status: 'error', message: 'ไม่พบบิลนี้ในระบบ' };

  const curStatus = salesSheet.getRange(targetRow, statusCol + 1).getValue();
  if (curStatus === 'ยกเลิก') return { status: 'error', message: 'บิลนี้ถูกยกเลิกไปแล้ว' };

  // คืนสต็อกสินค้าที่เคยตัดไป
  const prodSheet = ss.getSheetByName('Products');
  if (prodSheet) {
    let items = [];
    try { items = JSON.parse(itemsJson); } catch (e) {}
    const prodRows = prodSheet.getDataRange().getValues();
    const prodHeaders = prodRows[0];
    const pIdCol = prodHeaders.indexOf('ProductID');
    const pStockCol = prodHeaders.indexOf('Stock');
    if (pIdCol >= 0 && pStockCol >= 0) {
      items.forEach(item => {
        for (let i = 1; i < prodRows.length; i++) {
          if (String(prodRows[i][pIdCol]) === String(item.id)) {
            const cur = Number(prodRows[i][pStockCol]) || 0;
            prodSheet.getRange(i + 1, pStockCol + 1).setValue(cur + Number(item.qty || 0));
            break;
          }
        }
      });
    }
  }

  salesSheet.getRange(targetRow, statusCol + 1).setValue('ยกเลิก');
  return { status: 'success' };
}

// ===== SETUP (รันครั้งแรกครั้งเดียว) =====
function setupSheets() {
  const ss = getSpreadsheet();

  let salesSheet = ss.getSheetByName('Sales');
  if (!salesSheet) {
    salesSheet = ss.insertSheet('Sales');
    salesSheet.getRange(1,1,1,10).setValues([
      ['SaleID','Time','Seller','SellerName','Customer','Phone','Note','Items','Total','Status']
    ]);
  }

  let usersSheet = ss.getSheetByName('Users');
  if (!usersSheet) {
    usersSheet = ss.insertSheet('Users');
    usersSheet.getRange(1,1,1,5).setValues([['Username','Password','Role','Name','CanViewReport']]);
    // No default accounts/passwords are created. Add authorized users manually, then run migrateUserPasswordsToHash().
  }

  Logger.log('Setup done!');
}



// ==========================================
// ส่วนรับข้อมูล เคลม ใบเสนอราคา มัดจำ รับซ่อม ยกเลิกบิล
// ==========================================
function doPost(e) {
  try {
    var data = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var action = String(data.action || '');

    // Public endpoint exception: login only. No other operation is allowed without a server session.
    if (action === 'login') return jsonResponse(login(data.username, data.password));
    if (action === 'validateSession') return jsonResponse(validateSession_(data.sessionToken));
    if (action === 'logout') return jsonResponse(logout_(data.sessionToken));

    var auth = getSession_(data.sessionToken);
    if (!auth) return jsonResponse({ ok: false, error: 'UNAUTHORIZED_OR_SESSION_EXPIRED' });

    // Explicit role checks are enforced here, not by the browser UI.
    if (action === 'getUsers' || action === 'getPendingDiscounts' || action === 'respondDiscount') {
      if (auth.role !== 'admin') return jsonResponse({ ok: false, error: 'FORBIDDEN' });
    }
    if (action === 'getSales' && !requireReportAccess_(auth)) {
      data.seller = auth.username; // staff without report permission can only view their own sales
    }

    // Authenticated read APIs formerly exposed through doGet.
    if (action === 'getProducts') {
      var productResult = JSON.parse(JSON.stringify(getCached('cache_products', 30, getProducts)));
      if (auth.role !== 'admin') productResult.products = (productResult.products || []).map(function(p) { p.costPrice = 0; return p; });
      return jsonResponse(productResult);
    }
    if (action === 'getSales') return jsonResponse(getCached('cache_sales_' + (data.date || '') + '_' + (data.seller || ''), 30, function() { return getSales(data.date, data.seller); }));
    if (action === 'getUsers') return jsonResponse(getUsers());
    if (action === 'getRepairs') {
      var repairsResult = getCached('cache_repairs', 30, getRepairs);
      if (!requireReportAccess_(auth)) repairsResult.repairs = (repairsResult.repairs || []).filter(function(x) { return String(x.seller || '') === String(auth.name); });
      return jsonResponse(repairsResult);
    }
    if (action === 'getClaims') {
      var claimsResult = getCached('cache_claims', 30, getClaims);
      if (!requireReportAccess_(auth)) claimsResult.claims = (claimsResult.claims || []).filter(function(x) { return String(x.seller || '') === String(auth.name); });
      return jsonResponse(claimsResult);
    }
    if (action === 'getDeposits') {
      var depositsResult = getCached('cache_deposits', 30, getDeposits);
      if (!requireReportAccess_(auth)) depositsResult.deposits = (depositsResult.deposits || []).filter(function(x) { return String(x.seller || '') === String(auth.name); });
      return jsonResponse(depositsResult);
    }
    if (action === 'getWarrantyLinks') return jsonResponse(getCached('cache_warranty', 120, getWarrantyLinks));
    if (action === 'getPendingDiscounts') return jsonResponse(getPendingDiscounts());
    if (action === 'submitDiscountRequest') return jsonResponse(submitDiscountRequest(data.seller || auth.name, auth.username, data.amount, data.total));
    if (action === 'pollDiscountRequest') return jsonResponse(pollDiscountRequestForUser_(data.reqId, auth));
    if (action === 'cancelDiscountRequest') return jsonResponse(cancelDiscountRequestForUser_(data.reqId, auth));
    if (action === 'respondDiscount') return jsonResponse(respondDiscount(data.reqId, data.status));
    if (action === 'addSale') {
      var saleData = data.data;
      if (typeof saleData === 'string') saleData = JSON.parse(saleData);
      if (!saleData || typeof saleData !== 'object') return jsonResponse({ ok: false, error: 'Invalid sale payload' });
      saleData.seller = auth.username;
      saleData.sellerName = auth.name;
      var addResult = addSale(saleData);
      CacheService.getScriptCache().removeAll(['cache_products', 'cache_sales__']);
      return jsonResponse(addResult);
    }
    if (action === 'ping') return jsonResponse({ ok: true, time: new Date().toISOString() });

    // Do not trust client-supplied employee identity for audit fields.
    if (data.action === 'saveClaim' || data.action === 'saveRepair' || data.action === 'updateRepair') data.seller = auth.name;
    if (data.action === 'saveQuote' || data.action === 'updateQuote') { var qAuth = data.data || data; qAuth.seller = auth.name; }
    if (data.action === 'saveDeposit' || data.action === 'updateDeposit') data.seller = auth.name;

    var ss = getSpreadsheet();

    // 🧹 ล้างแคชทันทีเมื่อมีการเขียนข้อมูลใดๆ กันหน้าเว็บเห็นข้อมูลเก่าค้างหลังบันทึก/แก้ไข/ยกเลิก
    CacheService.getScriptCache().removeAll(['cache_products', 'cache_sales__', 'cache_repairs', 'cache_claims', 'cache_deposits']);

    // 1. รับข้อมูลเคลมสินค้า
    if (action === "saveClaim") {
      var sheet = ss.getSheetByName("Claims");
      if (!sheet) sheet = ss.insertSheet("Claims");
      sheet.getRange(1, 1, 1, 11).setValues([[
        "รหัสเคลม", "วันที่", "ชื่อลูกค้า", "เบอร์โทร", "สินค้า", "S/N",
        "วันที่ซื้อ", "อาการเสีย", "Remark", "พนักงาน", "สถานะงาน"
      ]]); // เขียนหัวคอลัมน์ใหม่ทุกครั้ง กันหัวตารางเพี้ยน
      var remark = "ที่อยู่: " + (data.address || "-") + "\nสิ่งที่นำมาด้วย: " + (data.acc || "-") + "\nDistry: " + (data.distry || "-");
      sheet.appendRow([data.id, data.date, data.cust, data.phone, data.item, data.sn, data.buyDate, data.symptom, remark, data.seller, ""]);
      return jsonResponse({"status": "success"});
    }

    // Quote record actions: support legacy 7-column Quotes sheet and nested payload.
    if (action === "saveQuote" || action === "updateQuote") {
      var qd = data.data || data;
      var sheet = ss.getSheetByName("Quotes");
      if (!sheet) sheet = ss.insertSheet("Quotes");
      if (sheet.getLastRow() === 0) sheet.appendRow(["รหัสใบเสนอราคา","วันที่","ชื่อลูกค้า","เบอร์โทร","ยอดรวม (บาท)","พนักงาน","รายการสินค้า"]);
      var qdata = sheet.getDataRange().getValues();
      var qrow = -1;
      if (action === "updateQuote") for (var qi=1; qi<qdata.length; qi++) if (String(qdata[qi][0])===String(qd.id)) { if (auth.role !== 'admin' && String(qdata[qi][5] || '') !== String(auth.name)) return jsonResponse({status:'error',message:'ไม่มีสิทธิ์แก้ไขใบเสนอราคาของพนักงานคนอื่น'}); qrow=qi+1; break; }
      if (action === "updateQuote" && qrow < 0) return jsonResponse({status:"error",message:"ไม่พบใบเสนอราคาเดิมสำหรับแก้ไข"});
      var qItems = typeof qd.items === 'string' ? qd.items : JSON.stringify(qd.items || []);
      if (qd.referenceId) { try { qItems = JSON.stringify({items: JSON.parse(qItems), referenceId: qd.referenceId}); } catch(qe) { qItems = JSON.stringify({items: qd.items || [], referenceId: qd.referenceId}); } }
      var qvalues = [qd.id, qd.date, qd.cust, qd.phone, qd.total, qd.seller, qItems];
      if (qrow > 0) sheet.getRange(qrow,1,1,7).setValues([qvalues]); else sheet.appendRow(qvalues);
      return jsonResponse({status:"success"});
    }
    if (action === "deleteQuote") {
      var qdd=data.data||data; var sheetDel=ss.getSheetByName("Quotes"); if (!sheetDel) return jsonResponse({status:"error",message:"Quotes sheet not found"});
      var qdel=sheetDel.getDataRange().getValues(), qdelrow=-1;
      for(var qdi=1;qdi<qdel.length;qdi++) if(String(qdel[qdi][0])===String(qdd.id)){if(auth.role !== 'admin' && String(qdel[qdi][5] || '') !== String(auth.name)) return jsonResponse({status:'error',message:'ไม่มีสิทธิ์ลบใบเสนอราคาของพนักงานคนอื่น'});qdelrow=qdi+1;break;}
      if(qdelrow<0) return jsonResponse({status:"error",message:"ไม่พบใบเสนอราคา"});
      sheetDel.deleteRow(qdelrow); return jsonResponse({status:"success"});
    }
    if (action === "getQuotes") {
      var sheetQ=ss.getSheetByName("Quotes"); if(!sheetQ || sheetQ.getLastRow()<2) return jsonResponse({status:"success",quotes:[]});
      var qrows=sheetQ.getDataRange().getValues(); var qlist=[];
      for(var qri=1;qri<qrows.length;qri++) if(qrows[qri][0] && (requireReportAccess_(auth) || String(qrows[qri][5] || '') === String(auth.name))) qlist.push({id:String(qrows[qri][0]),date:String(qrows[qri][1]||''),cust:String(qrows[qri][2]||''),phone:String(qrows[qri][3]||''),total:Number(qrows[qri][4]||0),seller:String(qrows[qri][5]||''),items:String(qrows[qri][6]||'')});
      return jsonResponse({status:"success",quotes:qlist});
    }

    // 3. รับข้อมูลมัดจำ
    if (action === "saveDeposit") {
      var sheetDeposit = ss.getSheetByName("Deposits");
      if (!sheetDeposit) sheetDeposit = ss.insertSheet("Deposits");
      sheetDeposit.getRange(1, 1, 1, 11).setValues([[
        "รหัสบิล", "วันที่", "ชื่อลูกค้า", "เบอร์โทร", "รายการสินค้า",
        "ยอดรวม", "มัดจำแล้ว", "คงเหลือ", "พนักงาน", "สถานะ", "รายการ(JSON)"
      ]]); // เขียนหัวคอลัมน์ใหม่ทุกครั้ง กันหัวตารางเพี้ยน
      var d = data || {};
      sheetDeposit.appendRow([d.id || "-", d.date || "-", d.cust || "ลูกค้าทั่วไป", d.phone || "-", d.items || "-", d.total || 0, d.deposit || 0, d.balance || 0, d.seller || "-", "ค้างชำระ", d.itemsJson || "[]"]);
      return jsonResponse({"status": "success"});
    }

    // 3b. ✏️ แก้ไขบิลมัดจำเดิม (แก้ก่อนรับของ/ยกเลิก)
    if (action === "updateDeposit") {
      var sheetDepositUpd = ss.getSheetByName("Deposits");
      if (!sheetDepositUpd) return jsonResponse({"status": "error", "message": "Deposits sheet not found"});

      var depUpdRows = sheetDepositUpd.getDataRange().getValues();
      var depUpdHeaders = depUpdRows[0];
      var depUpdIdCol = depUpdHeaders.indexOf('รหัสบิล');
      var depUpdStatusCol = depUpdHeaders.indexOf('สถานะ');
      var targetDepUpdRow = -1;
      for (var dui = 1; dui < depUpdRows.length; dui++) {
        if (String(depUpdRows[dui][depUpdIdCol]) === String(data.id)) { if (auth.role !== 'admin' && String(depUpdRows[dui][8] || '') !== String(auth.name)) return jsonResponse({status:'error',message:'ไม่มีสิทธิ์แก้ไขบิลมัดจำของพนักงานคนอื่น'}); targetDepUpdRow = dui + 1; break; }
      }
      if (targetDepUpdRow === -1) return jsonResponse({"status": "error", "message": "ไม่พบบิลมัดจำนี้"});

      var keepStatus = depUpdStatusCol >= 0 ? sheetDepositUpd.getRange(targetDepUpdRow, depUpdStatusCol + 1).getValue() : "ค้างชำระ";
      sheetDepositUpd.getRange(targetDepUpdRow, 1, 1, 11).setValues([[
        data.id || "-", data.date || "-", data.cust || "ลูกค้าทั่วไป", data.phone || "-", data.items || "-",
        data.total || 0, data.deposit || 0, data.balance || 0, data.seller || "-", keepStatus || "ค้างชำระ", data.itemsJson || "[]"
      ]]);
      return jsonResponse({"status": "success"});
    }

    // 3c. ❌ ยกเลิกบิลมัดจำ
    if (action === "cancelDeposit") {
      var sheetDepositCancel = ss.getSheetByName("Deposits");
      if (!sheetDepositCancel) return jsonResponse({"status": "error", "message": "Deposits sheet not found"});

      var depCancelRows = sheetDepositCancel.getDataRange().getValues();
      var depCancelHeaders = depCancelRows[0];
      var depCancelIdCol = depCancelHeaders.indexOf('รหัสบิล');
      var depCancelStatusCol = depCancelHeaders.indexOf('สถานะ');
      var targetDepCancelRow = -1;
      for (var dci = 1; dci < depCancelRows.length; dci++) {
        if (String(depCancelRows[dci][depCancelIdCol]) === String(data.id)) { if (auth.role !== 'admin' && String(depCancelRows[dci][8] || '') !== String(auth.name)) return jsonResponse({status:'error',message:'ไม่มีสิทธิ์ยกเลิกบิลมัดจำของพนักงานคนอื่น'}); targetDepCancelRow = dci + 1; break; }
      }
      if (targetDepCancelRow === -1) return jsonResponse({"status": "error", "message": "ไม่พบบิลมัดจำนี้"});

      sheetDepositCancel.getRange(targetDepCancelRow, depCancelStatusCol + 1).setValue('ยกเลิก');
      return jsonResponse({"status": "success"});
    }

    // 4. 🛠️ รับข้อมูลระบบรับซ่อม
    if (action === "saveRepair") {
      var sheetRepair = ss.getSheetByName("Repairs");
      if (!sheetRepair) sheetRepair = ss.insertSheet("Repairs");
      sheetRepair.getRange(1, 1, 1, 16).setValues([[
        "รหัสซ่อม", "วันที่รับซ่อม", "ชื่อลูกค้า", "เบอร์โทร", "สินค้า",
        "อาการเสีย", "สิ่งที่นำมาด้วย", "ราคาประเมินแจ้งซ่อม", "ยอดชำระ",
        "ที่อยู่ส่งกลับ", "Remark", "พนักงาน", "สถานะงาน",
        "อะไหล่(JSON)", "ค่าแรง", "บิลขายอะไหล่อ้างอิง"
      ]]); // เขียนหัวคอลัมน์ใหม่ทุกครั้ง กันหัวตารางเพี้ยน
      sheetRepair.appendRow([
        data.id || "-",
        data.date || "-",
        data.cust || "-",
        data.phone || "-",
        data.item || "-",
        data.symptom || "-",
        data.acc || "-",
        data.estimate || "-",
        data.paid || "-",
        data.address || "-",
        data.remark || "-",
        data.seller || "-",
        "",
        data.partsJson || "[]",
        data.labor || "",
        data.linkedSaleId || ""
      ]);
      return jsonResponse({"status": "success"});
    }

    // 5. 🗑️ ยกเลิกบิลขาย (คืนสต็อก + ไม่นับยอดขาย)
    if (action === "cancelSale") {
      var cancelResult = cancelSaleAction(data.id, auth);
      return jsonResponse(cancelResult);
    }

    // 6. ✏️ แก้ไข/อัปเดตบิลรับซ่อมเดิม (ปิดงานด้วยราคาสุดท้าย) - ไม่แตะสถานะงานเดิม
    if (action === "updateRepair") {
      var sheetRepairUpd = ss.getSheetByName("Repairs");
      if (!sheetRepairUpd) return jsonResponse({"status": "error", "message": "Repairs sheet not found"});

      var repRows = sheetRepairUpd.getDataRange().getValues();
      var targetRepRow = -1;
      for (var ri = 1; ri < repRows.length; ri++) {
        if (String(repRows[ri][0]) === String(data.id)) { if (auth.role !== 'admin' && String(repRows[ri][11] || '') !== String(auth.name)) return jsonResponse({status:'error',message:'ไม่มีสิทธิ์แก้ไขงานซ่อมของพนักงานคนอื่น'}); targetRepRow = ri + 1; break; }
      }
      var keepRepStatus = (targetRepRow !== -1 && repRows[targetRepRow - 1].length > 12) ? repRows[targetRepRow - 1][12] : "";

      var newRepRow = [
        data.id || "-", data.date || "-", data.cust || "-", data.phone || "-",
        data.item || "-", data.symptom || "-", data.acc || "-",
        data.estimate || "-", data.paid || "-", data.address || "-",
        data.remark || "-", data.seller || "-", keepRepStatus || "",
        data.partsJson || "[]", data.labor || "", data.linkedSaleId || ""
      ];

      if (targetRepRow === -1) {
        sheetRepairUpd.appendRow(newRepRow); // ไม่เจอรหัสเดิม เพิ่มเป็นแถวใหม่แทน
      } else {
        sheetRepairUpd.getRange(targetRepRow, 1, 1, newRepRow.length).setValues([newRepRow]);
      }
      return jsonResponse({"status": "success"});
    }

    // 6b. ✅ จบงานซ่อม (แค่ทำเครื่องหมาย ไม่ลบข้อมูล)
    if (action === "completeRepair") {
      var sheetRepairDone = ss.getSheetByName("Repairs");
      if (!sheetRepairDone) return jsonResponse({"status": "error", "message": "Repairs sheet not found"});
      var repDoneRows = sheetRepairDone.getDataRange().getValues();
      var targetRepDoneRow = -1;
      for (var rdi = 1; rdi < repDoneRows.length; rdi++) {
        if (String(repDoneRows[rdi][0]) === String(data.id)) { if (auth.role !== 'admin' && String(repDoneRows[rdi][11] || '') !== String(auth.name)) return jsonResponse({status:'error',message:'ไม่มีสิทธิ์ปิดงานซ่อมของพนักงานคนอื่น'}); targetRepDoneRow = rdi + 1; break; }
      }
      if (targetRepDoneRow === -1) return jsonResponse({"status": "error", "message": "ไม่พบรายการซ่อมนี้"});
      sheetRepairDone.getRange(targetRepDoneRow, 13).setValue('จบงานแล้ว');
      return jsonResponse({"status": "success"});
    }

    // 6c. ✅ จบงานเคลม (แค่ทำเครื่องหมาย ไม่ลบข้อมูล)
    if (action === "completeClaim") {
      var sheetClaimDone = ss.getSheetByName("Claims");
      if (!sheetClaimDone) return jsonResponse({"status": "error", "message": "Claims sheet not found"});
      var claimDoneRows = sheetClaimDone.getDataRange().getValues();
      var targetClaimDoneRow = -1;
      for (var cdi = 1; cdi < claimDoneRows.length; cdi++) {
        if (String(claimDoneRows[cdi][0]) === String(data.id)) { if (auth.role !== 'admin' && String(claimDoneRows[cdi][9] || '') !== String(auth.name)) return jsonResponse({status:'error',message:'ไม่มีสิทธิ์ปิดงานเคลมของพนักงานคนอื่น'}); targetClaimDoneRow = cdi + 1; break; }
      }
      if (targetClaimDoneRow === -1) return jsonResponse({"status": "error", "message": "ไม่พบรายการเคลมนี้"});
      sheetClaimDone.getRange(targetClaimDoneRow, 11).setValue('จบงานแล้ว');
      return jsonResponse({"status": "success"});
    }

    // 7. ✅ ปิดบิลมัดจำ (ลูกค้ามารับของ/ตัดขายจริงแล้ว) - อัปเดตสถานะเป็น "รับของแล้ว"
    if (action === "completeDeposit") {
      var sheetDep = ss.getSheetByName("Deposits");
      if (!sheetDep) return jsonResponse({"status": "error", "message": "Deposits sheet not found"});

      var depRows = sheetDep.getDataRange().getValues();
      var depHeaders = depRows[0];
      var depIdCol = depHeaders.indexOf('รหัสบิล');
      var depStatusCol = depHeaders.indexOf('สถานะ');
      var targetDepRow = -1;
      for (var di = 1; di < depRows.length; di++) {
        if (String(depRows[di][depIdCol]) === String(data.id)) { if (auth.role !== 'admin' && String(depRows[di][8] || '') !== String(auth.name)) return jsonResponse({status:'error',message:'ไม่มีสิทธิ์ปิดบิลมัดจำของพนักงานคนอื่น'}); targetDepRow = di + 1; break; }
      }
      if (targetDepRow === -1) return jsonResponse({"status": "error", "message": "ไม่พบบิลมัดจำนี้"});

      sheetDep.getRange(targetDepRow, depStatusCol + 1).setValue('รับของแล้ว');

      // เก็บเลขบิลขายที่เชื่อมไว้ ถ้ามีคอลัมน์ "บิลขายอ้างอิง" อยู่แล้ว (ถ้าไม่มีคอลัมน์นี้จะข้ามไปเฉยๆ ไม่ error)
      var depSaleRefCol = depHeaders.indexOf('บิลขายอ้างอิง');
      if (depSaleRefCol >= 0 && data.linkedSaleId) {
        sheetDep.getRange(targetDepRow, depSaleRefCol + 1).setValue(String(data.linkedSaleId));
      }
      return jsonResponse({"status": "success"});
    }

  } catch (error) {
    return jsonResponse({"status": "error", "message": 'คำขอไม่สำเร็จ กรุณาตรวจสอบข้อมูลหรือแจ้งผู้ดูแลระบบ' });
  }
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}