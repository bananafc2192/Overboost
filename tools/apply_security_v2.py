from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
USERS_RE = re.compile(r"const USERS\s*=\s*\{.*?\n\};\n\n", re.S)
API_LINE = "const SCRIPT_URL = API_URL; // endpoint เดียวกัน ใช้ตัวแปรกลางตัวเดียว ป้องกันปัญหา URL ไม่ตรงกัน/มองไม่เห็นข้ามฟังก์ชัน"

HELPER = r'''const SCRIPT_URL = API_URL;

// Security V2: all Apps Script API calls are POSTed and carry a server-issued session token.
// This compatibility layer also converts legacy GET-style call sites without changing business workflows.
const OVB_TOKEN_KEY = 'ovb_access_token';
const OVB_NATIVE_FETCH = window.fetch.bind(window);
function ovbClearPrivateCaches() {
  ['ovb_session','ovb_sales','ovb_repairs','ovb_claims','ovb_products','products'].forEach(k => localStorage.removeItem(k));
  sessionStorage.removeItem(OVB_TOKEN_KEY);
}
function ovbShowLoginAfterAuthFailure() {
  if (window.__ovbAuthFailHandled) return;
  window.__ovbAuthFailHandled = true;
  try { if (typeof stopDiscPolling === 'function') stopDiscPolling(); } catch(e) {}
  try { if (typeof adminPollTimer !== 'undefined' && adminPollTimer) { clearInterval(adminPollTimer); adminPollTimer = null; } } catch(e) {}
  try { currentUser = null; } catch(e) {}
  ovbClearPrivateCaches();
  const login = document.getElementById('login-screen');
  const app = document.getElementById('app');
  if (login) login.style.display = 'flex';
  if (app) app.style.display = 'none';
  const err = document.getElementById('l-err');
  if (err) { err.textContent = 'Session หมดอายุหรือถูกยกเลิก กรุณาเข้าสู่ระบบใหม่'; err.style.display = 'block'; }
}
if (!sessionStorage.getItem(OVB_TOKEN_KEY)) ovbClearPrivateCaches();
window.fetch = async function(input, init) {
  const rawUrl = (typeof input === 'string') ? input : (input && input.url ? input.url : '');
  if (rawUrl && (rawUrl === API_URL || rawUrl.indexOf(API_URL + '?') === 0)) {
    let payload = {};
    const method = String((init && init.method) || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD') {
      const parsed = new URL(rawUrl, window.location.href);
      parsed.searchParams.forEach((v, k) => { payload[k] = v; });
    } else {
      const body = init && init.body;
      if (typeof body === 'string' && body.trim()) {
        try { payload = JSON.parse(body); }
        catch(e) { throw new Error('รูปแบบคำขอ API ไม่ถูกต้อง'); }
      } else if (body instanceof URLSearchParams) {
        body.forEach((v,k) => { payload[k] = v; });
      }
    }
    const action = String(payload.action || '');
    if (action !== 'login') {
      const token = sessionStorage.getItem(OVB_TOKEN_KEY);
      if (!token) {
        ovbShowLoginAfterAuthFailure();
        return new Response(JSON.stringify({ok:false,status:'error',code:'AUTH_REQUIRED',error:'กรุณาเข้าสู่ระบบใหม่'}), {status:401,headers:{'Content-Type':'application/json'}});
      }
      payload.token = token;
    }
    const response = await OVB_NATIVE_FETCH(API_URL, {method:'POST', body:JSON.stringify(payload)});
    try {
      const check = await response.clone().json();
      if (check && (check.code === 'AUTH_REQUIRED' || check.code === 'SESSION_REVOKED')) ovbShowLoginAfterAuthFailure();
    } catch(e) {}
    return response;
  }
  return OVB_NATIVE_FETCH(input, init);
};
'''

def patch_file(filename):
    path = ROOT / filename
    s = path.read_text(encoding='utf-8')
    if "const OVB_TOKEN_KEY = 'ovb_access_token';" in s:
        print(f"{filename}: already patched")
        return False

    s, count = USERS_RE.subn('// Local username/password fallbacks removed in Security V2. Authentication is server-side only.\n\n', s, count=1)
    if count != 1:
        raise RuntimeError(f"{filename}: could not remove embedded USERS credentials")
    if API_LINE not in s:
        raise RuntimeError(f"{filename}: API_URL insertion anchor not found")
    s = s.replace(API_LINE, HELPER, 1)

    start = s.index('async function doLogin() {')
    end = s.index("document.getElementById('l-pass').addEventListener", start)
    mobile = filename == 'index-mobile.html'
    success_extra = '\n      syncMobilePermissions();' if mobile else ''
    new_login = f'''async function doLogin() {{
  const u = document.getElementById('l-user').value.trim().toLowerCase();
  const p = document.getElementById('l-pass').value;
  const btn = document.querySelector('.btn-login');
  btn.textContent = 'กำลังตรวจสอบ...';
  btn.disabled = true;
  document.getElementById('l-err').style.display = 'none';
  try {{
    const data = await fetchWithRetry(API_URL + '?action=login&username=' + encodeURIComponent(u) + '&password=' + encodeURIComponent(p));
    if (!data || !data.ok || !data.token || !data.user) throw new Error((data && data.error) || 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
    sessionStorage.setItem(OVB_TOKEN_KEY, data.token);
    window.__ovbAuthFailHandled = false;
    currentUser = data.user;
    ovbShowAuthenticatedApp();
  }} catch(e) {{
    sessionStorage.removeItem(OVB_TOKEN_KEY);
    document.getElementById('l-err').textContent = e.message || 'เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่';
    document.getElementById('l-err').style.display = 'block';
  }} finally {{
    btn.textContent = 'เข้าสู่ระบบ';
    btn.disabled = false;
  }}
}}
function ovbShowAuthenticatedApp() {{
  if (!currentUser || !currentUser.username) throw new Error('ข้อมูลผู้ใช้จาก Server ไม่ถูกต้อง');
  const login = document.getElementById('login-screen');
  const app = document.getElementById('app');
  if (login) login.style.display = 'none';
  if (app) {{ app.style.display = 'flex'; app.style.flexDirection = 'column'; }}
  const name = document.getElementById('user-name-display');
  if (name) name.textContent = currentUser.name || currentUser.username;
  document.querySelectorAll('.admin-only').forEach(el => el.style.display = currentUser.role === 'admin' ? 'block' : 'none');
  const report = document.getElementById('tab-report');
  if (report) report.style.display = (currentUser.role === 'admin' || currentUser.canViewReport) ? 'inline-block' : 'none';
{success_extra}
  initApp();
}}
'''
    s = s[:start] + new_login + s[end:]

    start = s.index('function doLogout() {')
    end = s.index('\nfunction initApp() {', start)
    mobile_logout = "  closeMobileMenu();\n  updateMobileNav('products');\n" if mobile else ''
    new_logout_restore = f'''async function doLogout() {{
  const token = sessionStorage.getItem(OVB_TOKEN_KEY);
  try {{ if (token) await fetch(SCRIPT_URL, {{method:'POST', body:JSON.stringify({{action:'logout'}})}}); }} catch(e) {{}}
  try {{ stopDiscPolling(); }} catch(e) {{}}
  if (adminPollTimer) {{ clearInterval(adminPollTimer); adminPollTimer = null; }}
  currentUser = null; cart = [];
  window.__ovbAuthFailHandled = false;
  ovbClearPrivateCaches();
{mobile_logout}  document.getElementById('login-screen').style.display = 'flex';
  document.getElementById('app').style.display = 'none';
  document.getElementById('l-user').value = '';
  document.getElementById('l-pass').value = '';
  document.getElementById('l-err').textContent = '';
  document.getElementById('l-err').style.display = 'none';
}}

// Restore only a server-issued token held in this browser tab; never trust a role cached in localStorage.
window.addEventListener('load', async function restoreSession() {{
  const token = sessionStorage.getItem(OVB_TOKEN_KEY);
  if (!token) return;
  try {{
    const data = await fetchWithRetry(API_URL + '?action=validateSession');
    if (!data || !data.ok || !data.user) throw new Error('Session หมดอายุ');
    currentUser = data.user;
    ovbShowAuthenticatedApp();
  }} catch(e) {{
    ovbShowLoginAfterAuthFailure();
    console.warn('Session restore rejected:', e.message);
  }}
}});
'''
    s = s[:start] + new_logout_restore + s[end:]

    s = s.replace("(typeof USERS !== 'undefined' && USERS[u]?.name) ? USERS[u].name : u", "(allSales.find(x => x.seller === u)?.sellerName) || u")
    if 'USERS[' in s or 'USERS.' in s or "localStorage.setItem('ovb_session'" in s or "localStorage.getItem('ovb_session'" in s:
        raise RuntimeError(f"{filename}: unsafe local credential/session reference remains")
    path.write_text(s, encoding='utf-8')
    print(f"{filename}: patched")
    return True

changed = False
for filename in ('index.html', 'index-mobile.html'):
    changed = patch_file(filename) or changed
if not changed:
    print('No changes needed.')
