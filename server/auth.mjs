// User accounts and sessions for the Veena server. Each user has their own
// library folder and media folder. Passwords are stored as scrypt hashes and
// are never returned to clients. The admin user is created automatically.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

const SCRYPT_KEYLEN = 32;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const USER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const ADMIN_NAME = 'admin';

function httpError(message, status = 400, code = '') {
  return Object.assign(new Error(message), { status, code });
}

function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(password), salt, SCRYPT_KEYLEN);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

function verifyPassword(password, record) {
  if (!record?.salt || !record?.hash) return false;
  let expected;
  try {
    expected = Buffer.from(record.hash, 'hex');
  } catch {
    return false;
  }
  const derived = scryptSync(String(password ?? ''), Buffer.from(record.salt, 'hex'), SCRYPT_KEYLEN);
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

function publicUser(user) {
  return {
    name: user.name,
    isAdmin: Boolean(user.isAdmin),
    hasPassword: Boolean(user.password),
    createdAt: user.createdAt || null,
  };
}

async function exists(target) {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

async function movePath(from, to) {
  try {
    await fsp.rename(from, to);
  } catch {
    await fsp.cp(from, to, { recursive: true });
    await fsp.rm(from, { recursive: true, force: true });
  }
}

export async function createAuth({ dataDir }) {
  const usersFile = path.join(dataDir, 'users.json');
  const sessionsFile = path.join(dataDir, 'sessions.json');
  const usersRoot = path.join(dataDir, 'users');
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.mkdir(usersRoot, { recursive: true });

  let db = null;
  try {
    const parsed = JSON.parse(await fsp.readFile(usersFile, 'utf8'));
    if (parsed && Array.isArray(parsed.users)) {
      db = {
        version: 1,
        users: parsed.users.filter(
          (u) => u && typeof u.name === 'string' && USER_NAME_RE.test(u.name)
        ),
      };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      console.warn(`Veena: could not read ${usersFile}, creating a fresh user list:`, err?.message || err);
    }
  }
  if (!db) db = { version: 1, users: [] };

  // The admin account always exists. On an upgrade, the old single library is
  // moved into the admin user folder. The admin starts without a password.
  let admin = db.users.find((u) => u.isAdmin) || db.users.find((u) => u.name.toLowerCase() === ADMIN_NAME);
  if (!admin) {
    admin = { name: ADMIN_NAME, isAdmin: true, password: null, createdAt: Date.now() };
    db.users.unshift(admin);
  }
  admin.isAdmin = true;

  const adminDir = path.join(usersRoot, admin.name.toLowerCase());
  const legacyState = path.join(dataDir, 'state.json');
  const adminState = path.join(adminDir, 'state.json');
  if ((await exists(legacyState)) && !(await exists(adminState))) {
    await fsp.mkdir(adminDir, { recursive: true });
    await movePath(legacyState, adminState);
  }
  const legacyMedia = path.join(dataDir, 'media');
  const adminMedia = path.join(adminDir, 'media');
  if ((await exists(legacyMedia)) && !(await exists(adminMedia))) {
    await fsp.mkdir(adminDir, { recursive: true });
    await movePath(legacyMedia, adminMedia);
  }

  async function writeDb() {
    const tmp = `${usersFile}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(db, null, 2));
    await fsp.rename(tmp, usersFile);
  }

  await writeDb();

  let sessions = {};
  try {
    const parsed = JSON.parse(await fsp.readFile(sessionsFile, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) sessions = parsed;
  } catch {
    sessions = {};
  }
  const now = Date.now();
  for (const key of Object.keys(sessions)) {
    if (!sessions[key] || (sessions[key].expiresAt || 0) <= now) delete sessions[key];
  }

  async function writeSessions() {
    const tmp = `${sessionsFile}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(sessions));
    await fsp.rename(tmp, sessionsFile);
  }

  function findUser(name) {
    const wanted = String(name || '').trim().toLowerCase();
    if (!wanted) return null;
    return db.users.find((u) => u.name.toLowerCase() === wanted) || null;
  }

  function adminUser() {
    return db.users.find((u) => u.isAdmin) || null;
  }

  function adminHasPassword() {
    return Boolean(adminUser()?.password);
  }

  function userDirName(name) {
    return String(name || '').trim().toLowerCase();
  }

  function userDir(user) {
    const dirName = userDirName(user?.name);
    if (!dirName || !USER_NAME_RE.test(dirName)) throw httpError('Invalid user name.', 400);
    return path.join(usersRoot, dirName);
  }

  return {
    publicUser,
    findUser,
    adminUser,
    adminHasPassword,
    listUsers() {
      return db.users.map(publicUser);
    },
    userDir,
    verifyLogin(name, password) {
      const user = findUser(name);
      if (!user) {
        // Run one hash so a missing user does not answer much faster.
        scryptSync(String(password ?? ''), 'veena-no-user-salt', SCRYPT_KEYLEN);
        return null;
      }
      if (user.password) {
        return verifyPassword(password, user.password) ? user : null;
      }
      return String(password ?? '') === '' ? user : null;
    },
    async createSession(user) {
      const token = randomBytes(32).toString('hex');
      const stamp = Date.now();
      for (const key of Object.keys(sessions)) {
        if ((sessions[key]?.expiresAt || 0) <= stamp) delete sessions[key];
      }
      sessions[hashToken(token)] = {
        user: user.name.toLowerCase(),
        createdAt: stamp,
        expiresAt: stamp + SESSION_TTL_MS,
      };
      await writeSessions();
      return token;
    },
    authenticateToken(token) {
      const raw = String(token || '').trim();
      if (!raw) return null;
      const entry = sessions[hashToken(raw)];
      if (!entry) return null;
      if ((entry.expiresAt || 0) <= Date.now()) {
        delete sessions[hashToken(raw)];
        writeSessions().catch(() => {});
        return null;
      }
      const user = findUser(entry.user);
      if (!user) return null;
      return user;
    },
    async logoutToken(token) {
      const raw = String(token || '').trim();
      if (!raw) return;
      const key = hashToken(raw);
      if (!sessions[key]) return;
      delete sessions[key];
      await writeSessions();
    },
    async invalidateSessions(user, keepToken = '') {
      const name = user.name.toLowerCase();
      const keepKey = keepToken ? hashToken(keepToken) : '';
      let changed = false;
      for (const key of Object.keys(sessions)) {
        if (sessions[key]?.user !== name) continue;
        if (keepKey && key === keepKey) continue;
        delete sessions[key];
        changed = true;
      }
      if (changed) await writeSessions();
    },
    async changePassword(user, currentPassword, newPassword) {
      const next = typeof newPassword === 'string' ? newPassword : '';
      if (!next) throw httpError('Enter a new password.', 400);
      if (next.length > 200) throw httpError('The new password is too long.', 400);
      if (user.password && !verifyPassword(currentPassword, user.password)) {
        throw httpError('The current password is wrong.', 400);
      }
      user.password = hashPassword(next);
      await writeDb();
      return user;
    },
    async addUser(name, password) {
      const clean = String(name || '').trim();
      if (!USER_NAME_RE.test(clean)) {
        throw httpError('Enter a user name with letters, numbers, dots, dashes or underscores (1 to 32 characters).', 400);
      }
      if (findUser(clean)) throw httpError('A user with that name already exists.', 409);
      const pass = typeof password === 'string' ? password : '';
      if (!pass) throw httpError('Enter a password for the new user.', 400);
      if (pass.length > 200) throw httpError('The password is too long.', 400);
      const user = {
        name: clean,
        isAdmin: false,
        password: hashPassword(pass),
        createdAt: Date.now(),
      };
      db.users.push(user);
      await writeDb();
      return user;
    },
    async removeUser(name, actor) {
      const user = findUser(name);
      if (!user) throw httpError('User not found.', 404);
      if (user.isAdmin) throw httpError('The admin user cannot be removed.', 400);
      if (actor && user.name.toLowerCase() === actor.name.toLowerCase()) {
        throw httpError('You cannot remove your own user.', 400);
      }
      const dirName = userDirName(user.name);
      db.users = db.users.filter((u) => u !== user);
      for (const key of Object.keys(sessions)) {
        if (sessions[key]?.user === dirName) delete sessions[key];
      }
      await writeDb();
      await writeSessions();
      await fsp.rm(path.join(usersRoot, dirName), { recursive: true, force: true }).catch(() => {});
      return user;
    },
  };
}
