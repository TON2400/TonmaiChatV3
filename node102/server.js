const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const isProduction = process.env.NODE_ENV === "production";
const PORT = Number(process.env.PORT || 3000);
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || (isProduction ? "" : "NotexXR24");
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || (isProduction ? "" : "SigmaLMPAGT3586");
const SESSION_TTL_MS = Number(process.env.SESSION_TTL_MS || 1000 * 60 * 60 * 12);
const MESSAGE_RETENTION_DAYS = Number(process.env.MESSAGE_RETENTION_DAYS || 30);

if (isProduction && (!ADMIN_USERNAME || !ADMIN_PASSWORD || ADMIN_PASSWORD === "change-this-before-deploy")) {
  throw new Error("Set ADMIN_USERNAME and ADMIN_PASSWORD before running in production.");
}

const rootDir = __dirname;
const publicDir = path.join(rootDir, "public");
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(rootDir, "data");
const dbPath = path.join(dataDir, "db.json");
const databaseUrl = process.env.DATABASE_URL || "";

const sessions = new Map();
let pgPool = null;

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon"
};

function hashPassword(password) {
  const iterations = 120000;
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.pbkdf2Sync(String(password), salt, iterations, 32, "sha256").toString("hex");
  return `pbkdf2$${iterations}$${salt}$${hash}`;
}

function legacyHashPassword(password) {
  return crypto.createHash("sha256").update(String(password)).digest("hex");
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left), "hex");
  const rightBuffer = Buffer.from(String(right), "hex");
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function verifyPassword(password, storedHash) {
  const value = String(storedHash || "");
  if (!value.startsWith("pbkdf2$")) {
    return safeEqual(legacyHashPassword(password), value);
  }

  const [, iterationsValue, salt, expectedHash] = value.split("$");
  const iterations = Number(iterationsValue);
  if (!iterations || !salt || !expectedHash) {
    return false;
  }

  const actualHash = crypto.pbkdf2Sync(String(password), salt, iterations, 32, "sha256").toString("hex");
  return safeEqual(actualHash, expectedHash);
}

function blankDb() {
  return { users: [], messages: [], groups: [], groupMembers: [] };
}

function ensureDatabase() {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  if (!fs.existsSync(dbPath)) {
    const now = new Date().toISOString();
    const admin = {
      id: "admin",
      username: ADMIN_USERNAME,
      displayName: "Admin",
      role: "admin",
      passwordHash: hashPassword(ADMIN_PASSWORD),
      createdAt: now
    };
    fs.writeFileSync(dbPath, JSON.stringify({ ...blankDb(), users: [admin] }, null, 2), "utf8");
    return;
  }

  const db = readDbRaw();
  db.users = Array.isArray(db.users) ? db.users : [];
  db.messages = Array.isArray(db.messages) ? db.messages : [];
  db.groups = Array.isArray(db.groups) ? db.groups : [];
  db.groupMembers = Array.isArray(db.groupMembers) ? db.groupMembers : [];
  writeDb(db);
}

function readDbRaw() {
  return JSON.parse(fs.readFileSync(dbPath, "utf8"));
}

function readDb() {
  ensureDatabase();
  return readDbRaw();
}

function writeDb(db) {
  fs.writeFileSync(dbPath, JSON.stringify(db, null, 2), "utf8");
}

function usePostgres() {
  return Boolean(databaseUrl);
}

function getPool() {
  if (!pgPool) {
    const { Pool } = require("pg");
    pgPool = new Pool({
      connectionString: databaseUrl,
      ssl: databaseUrl.includes("localhost") ? false : { rejectUnauthorized: false }
    });
  }
  return pgPool;
}

async function query(sql, params = []) {
  return getPool().query(sql, params);
}

async function initDatabase() {
  if (!usePostgres()) {
    ensureDatabase();
    const db = readDb();
    const admin = db.users.find((user) => user.id === "admin" || user.role === "admin");
    if (admin && (admin.username !== ADMIN_USERNAME || !verifyPassword(ADMIN_PASSWORD, admin.passwordHash))) {
      admin.username = ADMIN_USERNAME;
      admin.passwordHash = hashPassword(ADMIN_PASSWORD);
      writeDb(db);
    }
    await cleanupExpiredMessages();
    return;
  }

  await query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS group_members (
      group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (group_id, user_id)
    )
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      to_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      group_id TEXT REFERENCES groups(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK ((to_id IS NOT NULL AND group_id IS NULL) OR (to_id IS NULL AND group_id IS NOT NULL))
    )
  `);
  await query("ALTER TABLE messages ALTER COLUMN to_id DROP NOT NULL").catch(() => {});
  await query("ALTER TABLE messages ADD COLUMN IF NOT EXISTS group_id TEXT REFERENCES groups(id) ON DELETE CASCADE");
  await query("CREATE INDEX IF NOT EXISTS messages_pair_idx ON messages (from_id, to_id, created_at)");
  await query("CREATE INDEX IF NOT EXISTS messages_group_idx ON messages (group_id, created_at)");

  const existing = await query("SELECT id FROM users WHERE id = 'admin' OR role = 'admin' LIMIT 1");
  if (existing.rowCount === 0) {
    await query(
      `INSERT INTO users (id, username, display_name, role, password_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW())`,
      ["admin", ADMIN_USERNAME, "Admin", "admin", hashPassword(ADMIN_PASSWORD)]
    );
  } else {
    await query("UPDATE users SET username = $1, password_hash = $2 WHERE id = $3", [
      ADMIN_USERNAME,
      hashPassword(ADMIN_PASSWORD),
      existing.rows[0].id
    ]);
  }
  await cleanupExpiredMessages();
}

function rowToUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    passwordHash: row.password_hash,
    createdAt: row.created_at
  };
}

function rowToGroup(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    createdBy: row.created_by,
    createdAt: row.created_at,
    memberCount: Number(row.member_count || 0)
  };
}

function rowToMessage(row) {
  return {
    id: row.id,
    from: row.from_id,
    to: row.to_id,
    groupId: row.group_id,
    text: row.text,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  };
}

function publicUser(user) {
  return { id: user.id, username: user.username, displayName: user.displayName, role: user.role };
}

function publicGroup(group) {
  return {
    id: group.id,
    name: group.name,
    createdBy: group.createdBy,
    memberCount: group.memberCount || 0
  };
}

async function findUserById(id) {
  if (!usePostgres()) {
    return readDb().users.find((user) => user.id === id) || null;
  }
  const result = await query("SELECT * FROM users WHERE id = $1", [id]);
  return rowToUser(result.rows[0]);
}

async function findUserByUsername(username) {
  if (!usePostgres()) {
    return readDb().users.find((user) => user.username === username) || null;
  }
  const result = await query("SELECT * FROM users WHERE username = $1", [username]);
  return rowToUser(result.rows[0]);
}

async function updateUserPasswordHash(id, passwordHash) {
  if (!usePostgres()) {
    const db = readDb();
    const user = db.users.find((item) => item.id === id);
    if (user) user.passwordHash = passwordHash;
    writeDb(db);
    return;
  }
  await query("UPDATE users SET password_hash = $1 WHERE id = $2", [passwordHash, id]);
}

async function updateDisplayName(id, displayName) {
  if (!usePostgres()) {
    const db = readDb();
    const user = db.users.find((item) => item.id === id);
    user.displayName = displayName;
    writeDb(db);
    return user;
  }
  const result = await query("UPDATE users SET display_name = $1 WHERE id = $2 RETURNING *", [displayName, id]);
  return rowToUser(result.rows[0]);
}

async function listOtherUsers(currentUserId) {
  if (!usePostgres()) {
    return readDb()
      .users.filter((item) => item.id !== currentUserId)
      .map(publicUser)
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }
  const result = await query("SELECT * FROM users WHERE id <> $1 ORDER BY display_name ASC", [currentUserId]);
  return result.rows.map(rowToUser).map(publicUser);
}

async function usernameExists(username) {
  if (!usePostgres()) {
    return readDb().users.some((user) => user.username === username);
  }
  const result = await query("SELECT 1 FROM users WHERE username = $1", [username]);
  return result.rowCount > 0;
}

async function createUserRecord(user) {
  if (!usePostgres()) {
    const db = readDb();
    db.users.push(user);
    writeDb(db);
    return user;
  }
  const result = await query(
    `INSERT INTO users (id, username, display_name, role, password_hash, created_at)
     VALUES ($1, $2, $3, $4, $5, NOW()) RETURNING *`,
    [user.id, user.username, user.displayName, user.role, user.passwordHash]
  );
  return rowToUser(result.rows[0]);
}

async function deleteUserRecord(id) {
  if (!usePostgres()) {
    const db = readDb();
    db.users = db.users.filter((user) => user.id !== id);
    db.messages = db.messages.filter((message) => message.from !== id && message.to !== id);
    db.groupMembers = db.groupMembers.filter((member) => member.userId !== id);
    const activeGroupIds = new Set(db.groupMembers.map((member) => member.groupId));
    db.groups = db.groups.filter((group) => activeGroupIds.has(group.id));
    writeDb(db);
    return;
  }
  await query("DELETE FROM users WHERE id = $1 AND role <> 'admin'", [id]);
}

async function getConversationMessages(currentUserId, withUserId) {
  if (!usePostgres()) {
    return readDb()
      .messages.filter(
        (message) =>
          !message.groupId &&
          ((message.from === currentUserId && message.to === withUserId) ||
            (message.from === withUserId && message.to === currentUserId))
      )
      .slice(-100);
  }
  const result = await query(
    `SELECT * FROM messages
     WHERE group_id IS NULL AND ((from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1))
     ORDER BY created_at DESC LIMIT 100`,
    [currentUserId, withUserId]
  );
  return result.rows.reverse().map(rowToMessage);
}

async function getGroupMessages(groupId) {
  if (!usePostgres()) {
    return readDb()
      .messages.filter((message) => message.groupId === groupId)
      .slice(-100);
  }
  const result = await query(
    "SELECT * FROM messages WHERE group_id = $1 ORDER BY created_at DESC LIMIT 100",
    [groupId]
  );
  return result.rows.reverse().map(rowToMessage);
}

async function createMessageRecord(message) {
  if (!usePostgres()) {
    const db = readDb();
    db.messages.push(message);
    writeDb(db);
    return message;
  }
  const result = await query(
    `INSERT INTO messages (id, from_id, to_id, group_id, text, created_at)
     VALUES ($1, $2, $3, $4, $5, NOW()) RETURNING *`,
    [message.id, message.from, message.to || null, message.groupId || null, message.text]
  );
  return rowToMessage(result.rows[0]);
}

async function listGroupsForUser(user) {
  if (!usePostgres()) {
    const db = readDb();
    const groupIds = new Set(
      user.role === "admin" ? db.groups.map((group) => group.id) : db.groupMembers.filter((m) => m.userId === user.id).map((m) => m.groupId)
    );
    return db.groups
      .filter((group) => groupIds.has(group.id))
      .map((group) => publicGroup({ ...group, memberCount: db.groupMembers.filter((m) => m.groupId === group.id).length }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  const result = await query(
    user.role === "admin"
      ? `SELECT g.*, COUNT(gm.user_id) AS member_count
         FROM groups g LEFT JOIN group_members gm ON gm.group_id = g.id
         GROUP BY g.id ORDER BY g.name ASC`
      : `SELECT g.*, COUNT(gm_all.user_id) AS member_count
         FROM groups g
         JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = $1
         LEFT JOIN group_members gm_all ON gm_all.group_id = g.id
         GROUP BY g.id ORDER BY g.name ASC`,
    user.role === "admin" ? [] : [user.id]
  );
  return result.rows.map(rowToGroup).map(publicGroup);
}

async function createGroupRecord(name, creatorId) {
  const group = { id: crypto.randomUUID(), name, createdBy: creatorId, createdAt: new Date().toISOString() };
  if (!usePostgres()) {
    const db = readDb();
    db.groups.push(group);
    db.groupMembers.push({ groupId: group.id, userId: creatorId, role: "owner", createdAt: group.createdAt });
    writeDb(db);
    return publicGroup({ ...group, memberCount: 1 });
  }
  await query("INSERT INTO groups (id, name, created_by, created_at) VALUES ($1, $2, $3, NOW())", [
    group.id,
    group.name,
    creatorId
  ]);
  await query("INSERT INTO group_members (group_id, user_id, role, created_at) VALUES ($1, $2, $3, NOW())", [
    group.id,
    creatorId,
    "owner"
  ]);
  return publicGroup({ ...group, memberCount: 1 });
}

async function isGroupMember(groupId, userId) {
  if (!usePostgres()) {
    return readDb().groupMembers.some((member) => member.groupId === groupId && member.userId === userId);
  }
  const result = await query("SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2", [groupId, userId]);
  return result.rowCount > 0;
}

async function addGroupMember(groupId, userId) {
  if (!usePostgres()) {
    const db = readDb();
    if (!db.groups.some((group) => group.id === groupId) || !db.users.some((user) => user.id === userId)) return false;
    if (!db.groupMembers.some((member) => member.groupId === groupId && member.userId === userId)) {
      db.groupMembers.push({ groupId, userId, role: "member", createdAt: new Date().toISOString() });
      writeDb(db);
    }
    return true;
  }
  const result = await query(
    `INSERT INTO group_members (group_id, user_id, role, created_at)
     VALUES ($1, $2, 'member', NOW())
     ON CONFLICT (group_id, user_id) DO NOTHING`,
    [groupId, userId]
  ).catch(() => null);
  return Boolean(result);
}

async function cleanupExpiredMessages() {
  const cutoff = new Date(Date.now() - MESSAGE_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  if (!usePostgres()) {
    const db = readDb();
    db.messages = db.messages.filter((message) => new Date(message.createdAt) > cutoff);
    writeDb(db);
    return;
  }
  await query("DELETE FROM messages WHERE created_at < $1", [cutoff.toISOString()]);
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.setHeader("Cache-Control", "no-store");
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        req.destroy();
        reject(new Error("Request body is too large"));
      }
    });
    req.on("end", () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(error);
      }
    });
  });
}

function getToken(req) {
  const header = req.headers.authorization || "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
}

async function getCurrentUser(req) {
  const token = getToken(req);
  const session = sessions.get(token);
  if (!session) return null;
  if (Date.now() - session.createdAt > SESSION_TTL_MS) {
    sessions.delete(token);
    return null;
  }
  return findUserById(session.userId);
}

function pruneSessions() {
  const now = Date.now();
  for (const [token, session] of sessions.entries()) {
    if (now - session.createdAt > SESSION_TTL_MS) sessions.delete(token);
  }
}

function sanitizeName(value) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, 40);
}

function sanitizeUsername(value) {
  return String(value || "").trim().toLowerCase().replace(/[^a-z0-9_.-]/g, "").slice(0, 24);
}

function createPassword() {
  return crypto.randomBytes(5).toString("base64url");
}

async function requireAuth(req, res) {
  const user = await getCurrentUser(req);
  if (!user) {
    sendJson(res, 401, { error: "Please sign in again." });
    return null;
  }
  return user;
}

async function requireAdmin(req, res) {
  const user = await requireAuth(req, res);
  if (!user) return null;
  if (user.role !== "admin") {
    sendJson(res, 403, { error: "Admin only." });
    return null;
  }
  return user;
}

async function handleApi(req, res, pathname) {
  if (req.method === "GET" && pathname === "/api/health") {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "POST" && pathname === "/api/login") {
    const body = await parseBody(req);
    const username = String(body.username || "").trim();
    const password = body.password || "";
    const user = await findUserByUsername(username);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      sendJson(res, 401, { error: "Invalid username or password." });
      return;
    }
    if (!String(user.passwordHash).startsWith("pbkdf2$")) {
      await updateUserPasswordHash(user.id, hashPassword(password));
    }
    pruneSessions();
    const token = crypto.randomBytes(24).toString("hex");
    sessions.set(token, { userId: user.id, createdAt: Date.now() });
    sendJson(res, 200, { token, user: publicUser(user) });
    return;
  }

  if (req.method === "POST" && pathname === "/api/logout") {
    const token = getToken(req);
    if (token) sessions.delete(token);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && pathname === "/api/me") {
    const user = await requireAuth(req, res);
    if (!user) return;
    sendJson(res, 200, { user: publicUser(user) });
    return;
  }

  if (req.method === "PATCH" && pathname === "/api/me") {
    const user = await requireAuth(req, res);
    if (!user) return;
    const body = await parseBody(req);
    const displayName = sanitizeName(body.displayName);
    if (displayName.length < 2) {
      sendJson(res, 400, { error: "Display name must be at least 2 characters." });
      return;
    }
    const target = await updateDisplayName(user.id, displayName);
    sendJson(res, 200, { user: publicUser(target) });
    return;
  }

  if (req.method === "GET" && pathname === "/api/users") {
    const user = await requireAuth(req, res);
    if (!user) return;
    sendJson(res, 200, { users: await listOtherUsers(user.id) });
    return;
  }

  if (req.method === "POST" && pathname === "/api/admin/users") {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const body = await parseBody(req);
    const username = sanitizeUsername(body.username || `user${Date.now()}`);
    const displayName = sanitizeName(body.displayName || username);
    const password = String(body.password || "").trim() || createPassword();
    if (username.length < 3) return sendJson(res, 400, { error: "Username must be at least 3 characters." });
    if (displayName.length < 2) return sendJson(res, 400, { error: "Display name must be at least 2 characters." });
    if (password.length < 6) return sendJson(res, 400, { error: "Password must be at least 6 characters." });
    if (await usernameExists(username)) return sendJson(res, 409, { error: "Username is already used." });

    const user = {
      id: crypto.randomUUID(),
      username,
      displayName,
      role: "user",
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString()
    };
    const createdUser = await createUserRecord(user);
    sendJson(res, 201, { user: publicUser(createdUser), password });
    return;
  }

  const deleteUserMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (req.method === "DELETE" && deleteUserMatch) {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const userId = decodeURIComponent(deleteUserMatch[1]);
    if (userId === admin.id) return sendJson(res, 400, { error: "Admin account cannot delete itself." });
    const target = await findUserById(userId);
    if (!target || target.role === "admin") return sendJson(res, 400, { error: "Cannot delete this account." });
    await deleteUserRecord(userId);
    for (const [token, session] of sessions.entries()) {
      if (session.userId === userId) sessions.delete(token);
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && pathname === "/api/groups") {
    const user = await requireAuth(req, res);
    if (!user) return;
    sendJson(res, 200, { groups: await listGroupsForUser(user) });
    return;
  }

  if (req.method === "POST" && pathname === "/api/groups") {
    const user = await requireAuth(req, res);
    if (!user) return;
    const body = await parseBody(req);
    const name = sanitizeName(body.name);
    if (name.length < 2) return sendJson(res, 400, { error: "Group name must be at least 2 characters." });
    const group = await createGroupRecord(name, user.id);
    sendJson(res, 201, { group });
    return;
  }

  const inviteMatch = pathname.match(/^\/api\/groups\/([^/]+)\/invite$/);
  if (req.method === "POST" && inviteMatch) {
    const user = await requireAuth(req, res);
    if (!user) return;
    const groupId = decodeURIComponent(inviteMatch[1]);
    if (user.role !== "admin" && !(await isGroupMember(groupId, user.id))) {
      sendJson(res, 403, { error: "You must be in this group to invite users." });
      return;
    }
    const body = await parseBody(req);
    const userId = String(body.userId || "");
    if (!(await findUserById(userId))) return sendJson(res, 400, { error: "User not found." });
    const ok = await addGroupMember(groupId, userId);
    if (!ok) return sendJson(res, 400, { error: "Group not found." });
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && pathname === "/api/messages") {
    const user = await requireAuth(req, res);
    if (!user) return;
    const url = new URL(req.url, `http://${req.headers.host}`);
    const withUserId = url.searchParams.get("with");
    const groupId = url.searchParams.get("group");
    if (groupId) {
      if (user.role !== "admin" && !(await isGroupMember(groupId, user.id))) {
        return sendJson(res, 403, { error: "You are not a member of this group." });
      }
      sendJson(res, 200, { messages: await getGroupMessages(groupId) });
      return;
    }
    if (!withUserId) return sendJson(res, 400, { error: "Choose a user or group first." });
    sendJson(res, 200, { messages: await getConversationMessages(user.id, withUserId) });
    return;
  }

  if (req.method === "POST" && pathname === "/api/messages") {
    const user = await requireAuth(req, res);
    if (!user) return;
    const body = await parseBody(req);
    const to = String(body.to || "");
    const groupId = String(body.groupId || "");
    const text = String(body.text || "").trim().slice(0, 1000);
    if (!text) return sendJson(res, 400, { error: "Please type a message." });
    if (groupId) {
      if (user.role !== "admin" && !(await isGroupMember(groupId, user.id))) {
        return sendJson(res, 403, { error: "You are not a member of this group." });
      }
      const message = {
        id: crypto.randomUUID(),
        from: user.id,
        to: null,
        groupId,
        text,
        createdAt: new Date().toISOString()
      };
      sendJson(res, 201, { message: await createMessageRecord(message) });
      return;
    }
    if (!(await findUserById(to))) return sendJson(res, 400, { error: "Recipient not found." });
    const message = {
      id: crypto.randomUUID(),
      from: user.id,
      to,
      groupId: null,
      text,
      createdAt: new Date().toISOString()
    };
    sendJson(res, 201, { message: await createMessageRecord(message) });
    return;
  }

  sendJson(res, 404, { error: "API not found." });
}

function serveStatic(req, res, pathname) {
  const requestedPath = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.normalize(path.join(publicDir, requestedPath));
  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(filePath, (error, content) => {
    if (error) {
      fs.readFile(path.join(publicDir, "index.html"), (fallbackError, fallback) => {
        if (fallbackError) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        res.writeHead(200, { "Content-Type": mimeTypes[".html"] });
        res.end(fallback);
      });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": mimeTypes[ext] || "application/octet-stream" });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'self'; frame-ancestors 'none'"
  );

  try {
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url.pathname);
      return;
    }
    serveStatic(req, res, url.pathname);
  } catch (error) {
    console.error(error);
    sendJson(res, 500, { error: "Server error." });
  }
});

async function start() {
  await initDatabase();
  setInterval(() => cleanupExpiredMessages().catch(console.error), 1000 * 60 * 60 * 6);
  server.listen(PORT, () => {
    console.log(`Chat server is running at http://localhost:${PORT}`);
    console.log(`Storage: ${usePostgres() ? "PostgreSQL/Supabase" : "JSON file"}`);
    console.log(`Message retention: ${MESSAGE_RETENTION_DAYS} days`);
    if (process.env.NODE_ENV === "production") {
      console.log(`Admin username: ${ADMIN_USERNAME}`);
    } else {
      console.log(`Admin login: ${ADMIN_USERNAME} / ${ADMIN_PASSWORD}`);
    }
  });
}

async function shutdown() {
  if (pgPool) await pgPool.end();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

start().catch((error) => {
  console.error(error);
  process.exit(1);
});
