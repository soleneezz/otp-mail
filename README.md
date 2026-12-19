# OTP จากเมล (GitHub Pages + Supabase)

หน้าเว็บอยู่บน GitHub Pages ข้อมูลและ Realtime อยู่ที่ Supabase ส่วนที่ไปอ่านเมลคือ Edge Function ชื่อ `mail-api`

กดดึงเลขหรือแก้เมลบนเครื่องหนึ่ง ทุกเครื่องที่เปิดหน้าเว็บอยู่จะเห็นตรงกันทันที

## ขั้นตั้งค่า (ทำตามลำดับ)

### 1) สร้างโปรเจกต์ Supabase
- สมัครที่ https://supabase.com แล้ว New project
- จดไว้สองอย่างจาก Project Settings > API: **Project URL** และ **anon key**
- จด **Project ref** (ตัวอักษรหน้า `.supabase.co` ใน URL)

### 2) สร้างตาราง
- ไปที่ SQL Editor > New query
- เปิดไฟล์ `supabase/schema.sql` ก๊อบทั้งไฟล์ไปวาง แล้วกด Run

### 3) สร้างบัญชีล็อกอิน และปิดไม่ให้คนอื่นสมัคร (สำคัญมาก)
- Authentication > Users > Add user > Create new user ใส่อีเมลกับรหัสผ่านของคุณ (ติ๊ก Auto Confirm User)
- Authentication > Sign In / Providers (หรือ Settings) ปิด **Allow new users to sign up**
- ถ้าไม่ปิด ใครรู้ลิงก์เว็บก็สมัครเข้ามาได้

### 4) ตั้งค่า Edge Function
ติดตั้ง Supabase CLI (https://supabase.com/docs/guides/local-development/cli/getting-started) แล้วเปิด terminal ในโฟลเดอร์นี้

```
supabase login
supabase init
supabase link --project-ref <Project ref>
```

สร้างกุญแจเข้ารหัส App Password แล้วตั้งเป็น secret (เก็บกุญแจนี้ไว้ที่ปลอดภัย ถ้าทำหายต้องใส่ App Password ใหม่ทุกเมล)

```
openssl rand -base64 32
supabase secrets set ENCRYPTION_KEY=<ค่าที่ได้จากคำสั่งบน>
```

ดีพลอย

```
supabase functions deploy mail-api
```

### 5) ใส่ค่าในหน้าเว็บ
แก้ไฟล์ `config.js` ใส่ Project URL กับ anon key (ห้ามใส่ service_role key)

### 6) ลองในเครื่องก่อน
```
python -m http.server 8000
```
เปิด http://localhost:8000 ล็อกอิน แล้วไปแท็บ "หลังบ้าน" > + เพิ่มเมล แล้วกด **ทดสอบ**
- ขึ้น "เชื่อมต่อได้" = ผ่าน แล้วลองกดขอ OTP ในแอป ตามด้วยปุ่ม "ดึงเลขล่าสุด" ในหน้าหลัก

### 7) ขึ้น GitHub Pages
- สร้าง repo ใหม่ อัปโหลดไฟล์ทั้งหมดในโฟลเดอร์นี้
- Settings > Pages > Source: Deploy from a branch > main / (root)
- รอสักครู่ จะได้ลิงก์ `https://ชื่อคุณ.github.io/ชื่อ-repo/`

## ถ้าติดปัญหา
- กด "ทดสอบ" แล้วขึ้นว่า "เชื่อมต่อเมลไม่ได้" (ไม่ใช่ "ล็อกอินไม่ได้") แปลว่า Edge Function ต่อ IMAP ไม่ได้ ให้ดู Logs ที่ Supabase > Edge Functions > mail-api > Logs แล้วส่งข้อความ error มาให้ผมดู
- "ล็อกอินไม่ได้" = อีเมลหรือ App Password ผิด หรือยังไม่ได้เปิด 2-Step Verification ใน Google Account
- ไม่เห็นเลขอัปเดตข้ามเครื่อง ตรวจว่ารัน `schema.sql` ครบ รวมบรรทัด `alter publication supabase_realtime`

## ความปลอดภัย
- App Password ถูกเข้ารหัส AES-GCM ก่อนเก็บ และตาราง `mail_secrets` ไม่มีสิทธิ์ให้หน้าเว็บอ่านเลย
- Edge Function ตรวจว่าเป็นผู้ใช้ที่ล็อกอินจริงทุกครั้ง และเข้าถึงได้เฉพาะเมลของเจ้าของ
- ไฟล์ `config.js` ที่มี anon key เปิดเผยได้ ไม่ใช่ความลับ แต่ต้องปิดการสมัครสมาชิกตามขั้นที่ 3
- ใช้กับเมลของตัวเองเท่านั้น
