const DISCORD = "https://discord.com/api/v10";
const now = () => Math.floor(Date.now() / 1000);
const j = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra }
});
const fail = (message, status = 400) => j({ error: message }, status);

function getCookie(req, name) {
  const raw = req.headers.get("Cookie") || "";
  const item = raw.split(";").map(x => x.trim()).find(x => x.startsWith(name + "="));
  return item ? decodeURIComponent(item.slice(name.length + 1)) : null;
}
function setCookie(name, value, maxAge) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
function clearCookie(name) {
  return `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
function randomToken(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return [...a].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function hash(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function discord(path, env, method = "GET", body) {
  const res = await fetch(DISCORD + path, {
    method,
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      "Content-Type": "application/json"
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  if (res.status === 204) return {};
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `Discord API returned ${res.status}`);
  return data;
}
async function owner(req, env) {
  const token = getCookie(req, "senate_session");
  if (!token) return null;
  const tokenHash = await hash(token);
  const row = await env.DB.prepare(
    "SELECT discord_user_id, username, avatar FROM sessions WHERE token_hash = ? AND expires_at > ?"
  ).bind(tokenHash, now()).first();
  if (!row || row.discord_user_id !== env.OWNER_DISCORD_ID) return null;
  return row;
}
async function requireOwner(req, env) {
  const user = await owner(req, env);
  return user || false;
}
async function bodyJson(req) {
  try { return await req.json(); } catch { return null; }
}
function discordAvatar(user) {
  if (!user.avatar) return `https://cdn.discordapp.com/embed/avatars/${Number(user.discriminator || 0) % 5}.png`;
  const ext = user.avatar.startsWith("a_") ? "gif" : "png";
  return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=256`;
}
function extractDiscordId(input) {
  const match = String(input || "").trim().match(/(?:discord(?:app)?\.com\/users\/)?(\d{17,20})\/?$/i);
  return match ? match[1] : null;
}
async function route(req, env) {
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method;

  if (path === "/api/health" && method === "GET") return j({ ok: true });

  if (path === "/api/auth/login" && method === "GET") {
    const state = randomToken(20);
    const redirect = new URL("https://discord.com/oauth2/authorize");
    redirect.searchParams.set("client_id", env.DISCORD_CLIENT_ID);
    redirect.searchParams.set("response_type", "code");
    redirect.searchParams.set("redirect_uri", `${env.APP_ORIGIN}/api/auth/callback`);
    redirect.searchParams.set("scope", "identify");
    redirect.searchParams.set("state", state);
    return new Response(null, {
      status: 302,
      headers: {
        Location: redirect.toString(),
        "Set-Cookie": setCookie("senate_oauth_state", state, 600)
      }
    });
  }

  if (path === "/api/auth/callback" && method === "GET") {
    const state = url.searchParams.get("state");
    const savedState = getCookie(req, "senate_oauth_state");
    const code = url.searchParams.get("code");
    if (!state || !savedState || state !== savedState || !code) return fail("Discord sign-in could not be verified. Please try again.", 400);

    const form = new URLSearchParams({
      client_id: env.DISCORD_CLIENT_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: "authorization_code",
      code,
      redirect_uri: `${env.APP_ORIGIN}/api/auth/callback`
    });
    const tokenRes = await fetch(`${DISCORD}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form
    });
    const tokenData = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok) return fail("Discord sign-in failed.", 401);

    const userRes = await fetch(`${DISCORD}/users/@me`, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const user = await userRes.json().catch(() => ({}));
    if (!userRes.ok) return fail("Could not read Discord account.", 401);
    if (user.id !== env.OWNER_DISCORD_ID) return new Response("This Discord account is not authorized as the Senate Owner.", { status: 403 });

    const session = randomToken();
    const tokenHash = await hash(session);
    await env.DB.prepare(
      "INSERT OR REPLACE INTO sessions (token_hash, discord_user_id, username, avatar, expires_at) VALUES (?, ?, ?, ?, ?)"
    ).bind(tokenHash, user.id, user.username, user.avatar || null, now() + 60 * 60 * 24 * 7).run();

    const headers = new Headers({ Location: env.APP_ORIGIN });
    headers.append("Set-Cookie", setCookie("senate_session", session, 60 * 60 * 24 * 7));
    headers.append("Set-Cookie", clearCookie("senate_oauth_state"));
    return new Response(null, { status: 302, headers });
  }

  if (path === "/api/auth/logout" && method === "POST") {
    const token = getCookie(req, "senate_session");
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await hash(token)).run();
    return j({ ok: true }, 200, { "Set-Cookie": clearCookie("senate_session") });
  }

  if (path === "/api/me" && method === "GET") {
    const user = await owner(req, env);
    return j({ isOwner: !!user, user: user ? { id: user.discord_user_id, username: user.username } : null });
  }

  if (path === "/api/staff" && method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT discord_user_id, username, global_name, avatar_url, senate_title, discord_role_name FROM staff WHERE visible = 1 ORDER BY added_at DESC"
    ).all();
    return j({ staff: results || [] });
  }

  if (path === "/api/bills" && method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT id, name, description, status, created_at, updated_at FROM bills ORDER BY updated_at DESC"
    ).all();
    return j({ bills: results || [] });
  }

  if (path === "/api/owner/roles" && method === "GET") {
    if (!await requireOwner(req, env)) return fail("Owner access required.", 403);
    const roles = await discord(`/guilds/${env.DISCORD_GUILD_ID}/roles`, env);
    return j({ roles: roles.filter(r => r.name !== "@everyone" && !r.managed).map(r => ({ id: r.id, name: r.name, position: r.position })).sort((a,b) => b.position - a.position) });
  }

  if (path === "/api/owner/preview-member" && method === "POST") {
    if (!await requireOwner(req, env)) return fail("Owner access required.", 403);
    const data = await bodyJson(req);
    const id = extractDiscordId(data?.discordLink);
    if (!id) return fail("Paste a valid Discord user profile link or 17–20 digit user ID.");
    const member = await discord(`/guilds/${env.DISCORD_GUILD_ID}/members/${id}`, env);
    return j({
      id: member.user.id,
      username: member.user.username,
      globalName: member.user.global_name || member.nick || member.user.username,
      avatarUrl: discordAvatar(member.user),
      currentRoleIds: member.roles || []
    });
  }

  if (path === "/api/owner/staff" && method === "POST") {
    if (!await requireOwner(req, env)) return fail("Owner access required.", 403);
    const data = await bodyJson(req);
    const id = extractDiscordId(data?.discordLink);
    const title = String(data?.senateTitle || "").trim().slice(0, 90);
    const roleId = String(data?.roleId || "");
    const visible = data?.visible === false ? 0 : 1;
    if (!id || !title || !roleId) return fail("Discord profile link, Senate title and Discord role are required.");

    const [member, roles] = await Promise.all([
      discord(`/guilds/${env.DISCORD_GUILD_ID}/members/${id}`, env),
      discord(`/guilds/${env.DISCORD_GUILD_ID}/roles`, env)
    ]);
    const role = roles.find(r => r.id === roleId && r.name !== "@everyone" && !r.managed);
    if (!role) return fail("That Discord role is unavailable or cannot be assigned.");
    await discord(`/guilds/${env.DISCORD_GUILD_ID}/members/${id}/roles/${roleId}`, env, "PUT");

    const user = member.user;
    await env.DB.prepare(
      `INSERT INTO staff (discord_user_id, username, global_name, avatar_url, senate_title, discord_role_id, discord_role_name, visible, added_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(discord_user_id) DO UPDATE SET username=excluded.username, global_name=excluded.global_name,
       avatar_url=excluded.avatar_url, senate_title=excluded.senate_title, discord_role_id=excluded.discord_role_id,
       discord_role_name=excluded.discord_role_name, visible=excluded.visible, added_at=excluded.added_at`
    ).bind(user.id, user.username, user.global_name || member.nick || user.username, discordAvatar(user), title, role.id, role.name, visible, now()).run();
    return j({ ok: true, message: `Saved ${user.username}; assigned Discord role ${role.name}.` });
  }

  if (path.startsWith("/api/owner/staff/") && method === "DELETE") {
    if (!await requireOwner(req, env)) return fail("Owner access required.", 403);
    const id = path.split("/").pop();
    const row = await env.DB.prepare("SELECT discord_role_id FROM staff WHERE discord_user_id = ?").bind(id).first();
    if (!row) return fail("Staff member not found.", 404);
    await discord(`/guilds/${env.DISCORD_GUILD_ID}/members/${id}/roles/${row.discord_role_id}`, env, "DELETE");
    await env.DB.prepare("DELETE FROM staff WHERE discord_user_id = ?").bind(id).run();
    return j({ ok: true, message: "Staff record and synchronized Discord role removed." });
  }

  if (path === "/api/owner/bills" && method === "POST") {
    if (!await requireOwner(req, env)) return fail("Owner access required.", 403);
    const data = await bodyJson(req);
    const name = String(data?.name || "").trim().slice(0, 140);
    const description = String(data?.description || "").trim().slice(0, 5000);
    const status = String(data?.status || "Introduced").trim().slice(0, 50);
    if (!name) return fail("Bill name is required.");
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO bills (id,name,description,status,created_at,updated_at) VALUES (?,?,?,?,?,?)")
      .bind(id, name, description, status, now(), now()).run();
    return j({ ok: true, id });
  }

  return fail("Not found.", 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await route(request, env); }
      catch (error) { return fail(error.message || "Unexpected server error.", 400); }
    }
    return env.ASSETS.fetch(request);
  }
};
