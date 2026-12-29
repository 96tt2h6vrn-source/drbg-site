// Scout back end. One function serves every /api/* route.
// Everything organization-specific (tools, grade scale, report fields, store name) comes from the
// active config, copied here by scripts/build.mjs from config/org.json (or ORG_CONFIG).
// Storage: Netlify Blobs (store "<config id>": users/<name>, reports/<id>).
// Auth: username + password (scrypt), signed session cookie (SESSION_SECRET).
import { getStore } from "@netlify/blobs";
import { scryptSync, randomBytes, timingSafeEqual, createHmac } from "node:crypto";
import ORG from "../lib/org.active.mjs";
import { validate, textKeys, allTools } from "../../scripts/validate.mjs";

const problems = validate(ORG);
if (problems.length) throw new Error("Invalid org config: " + problems.join("; "));

const COOKIE = `${ORG.id}_session`;
const SESSION_DAYS = 14;
const ROLES = ["admin", "scout"];
const TOOLS = allTools(ORG);
const TEXT = textKeys(ORG);
const KINDS = ORG.templates.map(t => t.id);
const GRADES = ORG.grading.scale.map(s => s.value);
const PROJ = ORG.projection.levels.map((_, i) => i + 1);
const REQUIRED = ORG.profile.fields.filter(f => f.required);

const store = () => getStore({ name: ORG.id, consistency: "strong" });
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const bad = (msg, status = 400) => json({ error: msg }, status);

/* ---------- passwords and sessions ---------- */
const hashPw = (pw, salt = randomBytes(16).toString("hex")) => ({ salt, hash: scryptSync(pw, salt, 64).toString("hex") });
const checkPw = (pw, u) => {
  const a = Buffer.from(scryptSync(pw, u.salt, 64).toString("hex"), "hex"), b = Buffer.from(u.hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
};
const secret = () => {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET is not set");
  return s;
};
const sign = v => createHmac("sha256", secret()).update(v).digest("base64url");
const makeToken = (user, ver) => {
  const payload = Buffer.from(JSON.stringify({ u: user, v: ver, exp: Date.now() + SESSION_DAYS * 864e5 })).toString("base64url");
  return `${payload}.${sign(payload)}`;
};
const readToken = t => {
  if (!t || !t.includes(".")) return null;
  const [payload, sig] = t.split(".");
  const want = sign(payload);
  if (sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try { const d = JSON.parse(Buffer.from(payload, "base64url").toString()); return d.exp > Date.now() ? d : null; } catch { return null; }
};
const cookie = (req, name) => (req.headers.get("cookie") || "").split(/;\s*/).map(c => c.split("=")).find(([k]) => k === name)?.[1];
const setCookie = (val, maxAge) => `${COOKIE}=${val}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

const getUser = async name => name ? await store().get(`users/${name}`, { type: "json" }) : null;
const publicUser = u => ({ user: u.user, name: u.name, role: u.role });
async function auth(req) {
  const t = readToken(cookie(req, COOKIE));
  if (!t) return null;
  const u = await getUser(t.u);
  return u && u.ver === t.v && !u.disabled ? u : null;
}

/* ---------- reports ---------- */
const clean = (s, n = 4000) => String(s ?? "").slice(0, n);
function sanitize(d) {
  const r = { kind: KINDS.includes(d.kind) ? d.kind : KINDS[0], proj: PROJ.includes(+d.proj) ? +d.proj : null, g: {} };
  for (const k of TEXT) r[k] = clean(d[k]);
  const photo = String(d.photo || "");
  r.photo = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo) && photo.length < 400000 ? photo : "";
  for (const t of TOOLS) {
    const v = d.g?.[t];
    if (!v) continue;
    const g = GRADES.includes(+v[0]) ? +v[0] : null, c = clean(v[1], 1000);
    if (g || c) r.g[t] = [g, c];
  }
  return r;
}
const slug = s => String(s || "player").toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").slice(0, 40) || "player";
const summary = r => ({ id: r.id, name: r.data.name, pos: r.data.pos, kind: r.data.kind, date: r.data.date, status: r.status, author: r.author, authorName: r.authorName, updated: r.updated, published: r.published || null });
const getReport = id => store().get(`reports/${id}`, { type: "json" });
const putReport = r => store().setJSON(`reports/${r.id}`, r);
async function allReports() {
  const { blobs } = await store().list({ prefix: "reports/" });
  const out = await Promise.all(blobs.map(b => store().get(b.key, { type: "json" })));
  return out.filter(Boolean);
}

/* ---------- router ---------- */
export default async (req, context) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/(\.netlify\/functions\/api|api)/, "") || "/";
  const m = req.method;
  let body = {};
  if (m === "POST" || m === "PUT") { try { body = await req.json(); } catch { body = {}; } }
  // Same-origin check for writes (blocks cross-site form posts).
  if (m !== "GET") {
    const origin = req.headers.get("origin");
    if (origin && new URL(origin).host !== url.host) return bad("Cross-site request refused", 403);
  }

  try {
    /* public */
    if (m === "GET" && path === "/public/players") {
      const list = (await allReports()).filter(r => r.status === "published").map(r => ({ id: r.id, ...r.data, published: r.published }));
      return json(list, 200, { "cache-control": "public, max-age=60" });
    }
    let mm;
    if (m === "GET" && (mm = path.match(/^\/public\/players\/([\w-]+)$/))) {
      const r = await getReport(mm[1]);
      return r && r.status === "published" ? json({ id: r.id, ...r.data, published: r.published }) : bad("Not found", 404);
    }

    /* first-time setup: creates the first admin when no users exist, guarded by SETUP_TOKEN */
    if (m === "POST" && path === "/setup") {
      if (!process.env.SETUP_TOKEN || body.token !== process.env.SETUP_TOKEN) return bad("Setup is not allowed", 403);
      const { blobs } = await store().list({ prefix: "users/" });
      if (blobs.length) return bad("Setup already done", 409);
      const users = Array.isArray(body.users) ? body.users : [];
      if (!users.length) return bad("No users given");
      for (const u of users) {
        const name = slug(u.user).replace(/-/g, "");
        if (!name || String(u.password || "").length < 10) return bad("Each user needs a username and a password of 10+ characters");
        await store().setJSON(`users/${name}`, { user: name, name: clean(u.name, 80) || name, role: ROLES.includes(u.role) ? u.role : "scout", ...hashPw(u.password), ver: 1, created: new Date().toISOString() });
      }
      return json({ ok: true, created: users.length });
    }

    if (m === "POST" && path === "/login") {
      const u = await getUser(slug(body.user).replace(/-/g, ""));
      // Same work whether or not the user exists, so timing does not reveal usernames.
      const ok = u && !u.disabled ? checkPw(String(body.password || ""), u) : (hashPw(String(body.password || "")), false);
      if (!ok) return bad("Wrong username or password", 401);
      return json(publicUser(u), 200, { "set-cookie": setCookie(makeToken(u.user, u.ver), SESSION_DAYS * 86400) });
    }
    if (m === "POST" && path === "/logout") return json({ ok: true }, 200, { "set-cookie": setCookie("", 0) });

    /* everything below needs a signed-in scout */
    const me = await auth(req);
    if (!me) return bad("Please sign in", 401);
    const admin = me.role === "admin";

    if (m === "GET" && path === "/me") return json(publicUser(me));

    if (m === "POST" && path === "/password") {
      if (!checkPw(String(body.current || ""), me)) return bad("Current password is wrong", 401);
      if (String(body.next || "").length < 10) return bad("New password needs 10+ characters");
      const u = { ...me, ...hashPw(body.next), ver: (me.ver || 1) + 1 };
      await store().setJSON(`users/${me.user}`, u);
      return json({ ok: true }, 200, { "set-cookie": setCookie(makeToken(u.user, u.ver), SESSION_DAYS * 86400) });
    }

    /* scouts (admin only): add, list, disable. This is how the team grows. */
    if (path === "/users") {
      if (!admin) return bad("Admins only", 403);
      if (m === "GET") {
        const { blobs } = await store().list({ prefix: "users/" });
        const us = await Promise.all(blobs.map(b => store().get(b.key, { type: "json" })));
        return json(us.filter(Boolean).map(u => ({ ...publicUser(u), disabled: !!u.disabled })));
      }
      if (m === "POST") {
        const name = slug(body.user).replace(/-/g, "");
        if (!name || String(body.password || "").length < 10) return bad("Username and a password of 10+ characters are required");
        const prev = await getUser(name);
        await store().setJSON(`users/${name}`, { ...(prev || {}), user: name, name: clean(body.name, 80) || name, role: ROLES.includes(body.role) ? body.role : "scout", ...hashPw(body.password), ver: (prev?.ver || 0) + 1, disabled: !!body.disabled, created: prev?.created || new Date().toISOString() });
        return json({ ok: true });
      }
    }

    if (m === "GET" && path === "/reports") {
      const list = (await allReports()).filter(r => admin || r.author === me.user || r.status === "published");
      return json(list.map(summary).sort((a, b) => (b.updated || "").localeCompare(a.updated || "")));
    }
    if (m === "POST" && path === "/reports") {
      const data = sanitize(body.data || {});
      const id = `${slug(data.name)}-${randomBytes(3).toString("hex")}`;
      const now = new Date().toISOString();
      const r = { id, data, status: "draft", author: me.user, authorName: me.name, created: now, updated: now };
      await putReport(r);
      return json({ ...summary(r), data: r.data }, 201);
    }
    if ((mm = path.match(/^\/reports\/([\w-]+)(\/(publish|unpublish|submit))?$/))) {
      const r = await getReport(mm[1]);
      if (!r) return bad("Not found", 404);
      const mine = r.author === me.user;
      if (!admin && !mine) return bad("Not your report", 403);
      const action = mm[3];
      if (m === "GET" && !action) return json({ ...summary(r), data: r.data });
      if (m === "PUT" && !action) {
        if (r.status === "published" && !admin) return bad("Published reports can only be changed by an admin", 403);
        r.data = sanitize(body.data || {}); r.updated = new Date().toISOString(); r.editedBy = me.user;
        await putReport(r);
        return json(summary(r));
      }
      if (m === "POST" && action === "submit") { if (r.status === "draft") r.status = "review"; r.updated = new Date().toISOString(); await putReport(r); return json(summary(r)); }
      if (m === "POST" && action === "publish") {
        if (!admin) return bad("Only an admin can publish", 403);
        const missing = REQUIRED.filter(f => !r.data[f.key]).map(f => f.label.toLowerCase());
        if (missing.length) return bad(`Add the ${missing.join(" and ")} before publishing`);
        r.status = "published"; r.published = new Date().toISOString(); r.publishedBy = me.user; r.updated = r.published;
        // Give the public page a readable address the first time it is published.
        if (r.id.startsWith("player-") && slug(r.data.name) !== "player") {
          const old = r.id; r.id = `${slug(r.data.name)}-${randomBytes(3).toString("hex")}`;
          await putReport(r); await store().delete(`reports/${old}`);
        } else await putReport(r);
        return json(summary(r));
      }
      if (m === "POST" && action === "unpublish") {
        if (!admin) return bad("Only an admin can unpublish", 403);
        r.status = "draft"; r.updated = new Date().toISOString(); await putReport(r); return json(summary(r));
      }
      if (m === "DELETE" && !action) {
        if (!admin && r.status !== "draft") return bad("Only drafts can be deleted by scouts", 403);
        await store().delete(`reports/${r.id}`); return json({ ok: true });
      }
    }
    return bad("Not found", 404);
  } catch (e) {
    console.error(e);
    return bad("Server error", 500);
  }
};

export const config = { path: "/api/*" };
