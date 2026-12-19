# Overboost Database — Security V2 (STAGING ONLY)

ชุดนี้จัดไว้สำหรับทดสอบเท่านั้น ยังไม่ใช่แพ็กเกจ Production และไม่ได้เปลี่ยนระบบที่พนักงานใช้อยู่

## สิ่งที่แพ็กเกจนี้ป้องกันไว้
- Backend จะไม่ทำงานจนกว่าจะตั้ง `OVB_ENVIRONMENT=TEST`, `OVB_TEST_SHEET_ID` และ `OVB_PRODUCTION_SHEET_ID_BLOCK` ใน Script Properties
- Backend จะปฏิเสธการใช้ Spreadsheet ID ของ Production โดยเทียบกับค่าที่เก็บส่วนตัวใน Script Properties (ไม่ฝัง Production ID ใน GitHub)
- หน้า Desktop/Mobile ไม่มี URL ของ Production แล้ว ต้องใส่ URL จาก Test Deployment เท่านั้น
- API ทุกคำสั่งยกเว้น Login ต้องมี Session Token ที่ Server ออกให้
- รหัสผ่านย้ายเป็น Salted HMAC-SHA256 และเก็บค่า Pepper ใน Script Properties

## ทำ Staging โดยไม่แตะ Production

### 1) สำเนา Google Sheets
1. เปิด Overboost Database ตัวจริง
2. เลือก File > Make a copy ตั้งชื่อ `Overboost TEST`
3. เปิดชีต `Users` ในสำเนา แล้วเปลี่ยนรหัสผ่านทุกบัญชีเป็นรหัสชั่วคราวสำหรับทดสอบ (ห้ามใช้รหัสจริง)
4. ลบ/แทนที่ข้อมูลลูกค้าจริงใน Sales, Repairs, Claims, Deposits และ Quotes ด้วยข้อมูลสมมติ ก่อนทดสอบ
5. คัดลอก Spreadsheet ID จาก URL ของสำเนาเท่านั้น

### 2) สร้าง Apps Script TEST แยก
1. เปิด `https://script.google.com/` แล้วสร้าง New project ชื่อ `Overboost TEST API`
2. วางไฟล์ `backend/Code-Security-V2-STAGING.gs` จาก Branch นี้ลงในโปรเจกต์ใหม่ทั้งหมด แล้วตั้งชื่อไฟล์เป็น `Code.gs`
3. เปิด Project Settings > Script Properties แล้วเพิ่ม:
   - `OVB_ENVIRONMENT` = `TEST`
   - `OVB_TEST_SHEET_ID` = Spreadsheet ID ของ `Overboost TEST`
   - `OVB_PRODUCTION_SHEET_ID_BLOCK` = Spreadsheet ID ของชีต Production เดิม (นำมาจาก `SHEET_ID` ใน Apps Script เดิม; ใส่ใน Script Properties เท่านั้น ห้ามใส่ใน GitHub)
4. กลับ Editor เลือก `migrateUserPasswordsToHash` แล้ว Run และอนุญาตสิทธิ์
5. ตรวจ Execution log ว่า `ok: true` และตรวจชีต Users ว่าคอลัมน์ `PasswordHash`, `PasswordSalt`, `Active` ถูกสร้าง และช่อง `Password` ของบัญชีทดสอบว่าง
6. ตั้งรหัสผ่านทดสอบใหม่อย่างน้อย 10 ตัวอักษรด้วย `setUserPassword()` ผ่านฟังก์ชัน runner ชั่วคราว แล้วลบ runner ออกทันที

### 3) Deploy เฉพาะ TEST API
1. Deploy > New deployment > Web app
2. Execute as: Me (บัญชีเจ้าของ TEST sheet)
3. Who has access: Anyone (จำเป็นเพราะหน้า GitHub Pages/localhost ไม่ได้ Login เป็น Google account; การป้องกันข้อมูลอยู่ที่ Server Session)
4. Deploy แล้วคัดลอก URL ที่ลงท้าย `/exec` ของ TEST เท่านั้น

### 4) ต่อหน้าเว็บทดลองแบบไม่อัป GitHub
1. ในโฟลเดอร์ `Overboost-main` เปิดทั้ง `index.html` และ `index-mobile.html` ด้วย Text Editor
2. ค้นหา `STAGING_URL_REQUIRED.invalid` ใน `API_URL` แล้วแทนที่ URL placeholder ด้วย URL `/exec` ของ TEST API ในทั้งสองไฟล์
3. เปิด Terminal/Command Prompt ในโฟลเดอร์ `Overboost-main` แล้วรัน `python -m http.server 8000`
4. เปิด `http://localhost:8000/index.html` เพื่อทดสอบ Desktop
5. สำหรับ Mobile ใช้ `http://localhost:8000/index-mobile.html` หรือ DevTools Device Mode

**ห้ามเปิดหน้าเว็บทดสอบก่อนแทน URL placeholder** และอย่าใช้ Production URL ในแพ็กเกจนี้

## กรณีทดสอบที่ควรทำ
- ไม่มี Token: `getProducts`, `getSales`, `getUsers`, `getClaims` ต้องถูกปฏิเสธ
- Login ถูกต้อง: ได้ Token และโหลดข้อมูลได้
- Login ผิด: เข้า App ไม่ได้ และไม่มี Offline fallback
- Staff: ไม่มีราคาทุน, อ่าน Users/Pending Discounts หรืออนุมัติส่วนลดไม่ได้
- Admin: เข้าถึงหน้าที่ได้รับอนุญาตได้
- Staff เห็นเฉพาะรายการของตัวเองใน Sales/Repairs/Claims/Deposits/Quotes ตามสิทธิ์
- ขายสินค้า/ยกเลิกบิล: Stock ลด/คืนถูกต้องใน TEST sheet เท่านั้น
- Save/Edit/Cancel Quote, Deposit, Repair, Claim ทำงานตามสิทธิ์
- Logout หรือระงับบัญชี: Token เดิมใช้ต่อไม่ได้
- ทดลองเปิด URL API ด้วย GET ต้องได้ `GET_DISABLED_USE_POST`
- ทดสอบ Desktop และ Mobile

## ข้อจำกัด/คำเตือน
- Session อยู่ใน Apps Script Cache และอาจถูกลบก่อนครบ 6 ชั่วโมงได้ ระบบจะให้ Login ใหม่ (fail closed)
- Token เป็น Bearer Token; ห้ามแชร์หรือใช้เครื่องสาธารณะ
- XSS บนหน้าเว็บอาจขโมย Token จาก sessionStorage ได้ ต้อง escape ข้อมูลที่แสดงและไม่ใส่ HTML ที่ไม่น่าเชื่อถือ
- หน้าเว็บ Security V2 ใช้ชื่อฟิลด์ `sessionToken` ให้ตรงกับ Backend; CI ตรวจสัญญานี้ไว้แล้ว
- แพ็กเกจนี้ยังไม่ผ่าน Integration Test กับบัญชี Google ของคุณ เพราะการสร้าง Sheet/Deployment ต้องทำในบัญชีเจ้าของเอง
- **ห้ามนำ Code.gs ชุด STAGING นี้ไปใช้กับ Production** เพราะตั้งใจล็อกให้ใช้เฉพาะ `TEST` เท่านั้น