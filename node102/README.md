# Node102 Chat

เว็บแชทแบบควบคุมบัญชีโดยผู้ดูแล สร้างด้วย Node.js ล้วน ๆ และรองรับฐานข้อมูล PostgreSQL ของ Supabase ผ่าน `DATABASE_URL`

## ฟีเจอร์หลัก

- ผู้ดูแลสร้างบัญชีผู้ใช้ พร้อมรับ username/password หลังสร้าง
- ผู้ดูแลลบบัญชีผู้ใช้ได้ ข้อความ direct message และ membership ของบัญชีนั้นจะถูกลบตาม
- แชทส่วนตัวแบบ 1 ต่อ 1
- สร้างกลุ่มแชทและเชิญผู้ใช้เข้ากลุ่ม
- ข้อความในระบบจะถูกลบอัตโนมัติเมื่ออายุเกิน 30 วัน
- ใช้ไฟล์ `data/db.json` ได้ตอนรัน local และใช้ Supabase PostgreSQL สำหรับงานจริง
- รองรับ Railway ผ่าน `railway.toml` และ `Dockerfile`

## รันในเครื่อง

```bash
npm install
npm start
```

เปิดเว็บที่:

```text
http://localhost:3000
```

ค่า login เริ่มต้นตอน local:

```text
username: NotexXR24
password: SigmaLMPAGT3586
```

## Environment Variables

ตั้งค่าจริงบน Railway หรือในเครื่องตัวเอง:

```text
NODE_ENV=production
PORT=3000
ADMIN_USERNAME=NotexXR24
ADMIN_PASSWORD=change-this-before-deploy
SESSION_TTL_MS=43200000
MESSAGE_RETENTION_DAYS=30
DATABASE_URL=postgresql://postgres:[YOUR-PASSWORD]@[YOUR-SUPABASE-HOST]:5432/postgres
```

หมายเหตุ: โปรเจกต์นี้ไม่ได้โหลด `.env` เอง ถ้ารัน local ด้วย `.env` ให้ export env ก่อน หรือใช้ Railway Variables/Supabase Variables ตอน deploy

## ใช้ Supabase เป็น Database

1. สร้าง project ใน Supabase
2. ไปที่ Project Settings > Database
3. คัดลอก connection string แบบ PostgreSQL
4. ใส่เป็น Railway Variable ชื่อ `DATABASE_URL`
5. ตั้ง `ADMIN_USERNAME` และ `ADMIN_PASSWORD`
6. Deploy service

เมื่อ server เริ่มทำงานครั้งแรก ระบบจะสร้างตารางเหล่านี้ให้อัตโนมัติ:

- `users`
- `groups`
- `group_members`
- `messages`

ข้อความ direct message จะเก็บ `to_id` ส่วนข้อความกลุ่มจะเก็บ `group_id`

## การลบข้อความอายุเกิน 30 วัน

ระบบเรียก cleanup ตอน server start และจะทำซ้ำทุก 6 ชั่วโมง โดยลบแถวใน `messages` ที่ `created_at` เก่ากว่า `MESSAGE_RETENTION_DAYS`

ค่า default คือ:

```text
MESSAGE_RETENTION_DAYS=30
```

## Deploy บน Railway

Railway รองรับ config as code ผ่าน `railway.toml` และจะ inject ค่า `PORT` ให้ service อัตโนมัติ แอปนี้อ่าน `process.env.PORT` อยู่แล้ว และมี healthcheck ที่ `/api/health`

Railway มี Free Trial สำหรับผู้ใช้ใหม่ที่เริ่มได้โดยไม่ต้องใช้บัตรเครดิต แต่ trial/แผนฟรีมีเครดิตและข้อจำกัดของตัวเอง ถ้าต้องใช้งานจริงต่อเนื่องให้เช็ก pricing ล่าสุดของ Railway ก่อน

ไฟล์ที่ใช้กับ Railway:

```text
Dockerfile
railway.toml
package.json
server.js
public/
```

### วิธีผ่าน GitHub

1. เอาโฟลเดอร์ `node102` ขึ้น GitHub repository
2. เข้า Railway แล้วเลือก New Project
3. เลือก Deploy from GitHub repo
4. ถ้า repo มีหลายโฟลเดอร์ ให้ตั้ง Root Directory เป็น:

```text
node102
```

5. ถ้า Railway ให้ตั้ง config file path เอง ให้ใช้:

```text
/node102/railway.toml
```

ถ้า repo มีแค่ไฟล์ใน `node102` ที่ root อยู่แล้ว ให้ใช้:

```text
/railway.toml
```

6. ไปที่ Variables แล้วเพิ่ม:

```text
NODE_ENV=production
ADMIN_USERNAME=NotexXR24
ADMIN_PASSWORD=รหัสแอดมินจริง
DATABASE_URL=postgresql://postgres:[YOUR-PASSWORD]@[YOUR-SUPABASE-HOST]:5432/postgres
SESSION_TTL_MS=43200000
MESSAGE_RETENTION_DAYS=30
```

7. ตั้ง Healthcheck Path เป็น:

```text
/api/health
```

8. Deploy

## Railway CLI แบบสั้น

ติดตั้ง Railway CLI แล้ว login:

```bash
railway login
```

ในโฟลเดอร์ `node102`:

```bash
railway init
railway up
```

ตั้ง variables ผ่าน Dashboard จะง่ายที่สุด หรือใช้ CLI:

```bash
railway variables --set "NODE_ENV=production"
railway variables --set "ADMIN_USERNAME=NotexXR24"
railway variables --set "ADMIN_PASSWORD=รหัสแอดมินจริง"
railway variables --set "DATABASE_URL=postgresql://postgres:[YOUR-PASSWORD]@[YOUR-SUPABASE-HOST]:5432/postgres"
railway variables --set "MESSAGE_RETENTION_DAYS=30"
```

## API ที่เพิ่มเข้ามา

```text
GET    /api/groups
POST   /api/groups
POST   /api/groups/:id/invite
DELETE /api/admin/users/:id
GET    /api/messages?group=:id
POST   /api/messages { groupId, text }
```

## ข้อควรรู้

ถ้าไม่มี `DATABASE_URL` ระบบจะใช้ `data/db.json` เหมาะสำหรับทดลองในเครื่องเท่านั้น เพราะบน hosting อย่าง Railway filesystem ของ container ไม่ควรถูกใช้เป็น database ถาวร

สำหรับใช้งานจริงบน Railway ให้ใช้ Supabase PostgreSQL เสมอ เพื่อให้ข้อมูลบัญชี กลุ่ม และข้อความคงอยู่ระยะยาว
