// Comment Bot: free Instagram and Facebook comment-to-DM replies on Cloudflare Workers.
// Someone comments a keyword on your post -> they get a public reply and a DM with your link.
// Everything is set up on the /admin page. The only secret is ADMIN_PASSWORD.

const API = "https://graph.facebook.com/v25.0";
const DAY = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 30;
const MAX_DM = 640; // Instagram limit for message text with a button
const MAX_BUTTON = 20; // Instagram limit for button text

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const lines = (text) => String(text || "").split("\n").map((s) => s.trim()).filter(Boolean);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const DEFAULT_RULE = {
  keyword: "link",
  link: "https://example.com",
  replies: "Thank you! I've sent it to your DMs :)\njust sent you the link :)\nSent! Check your inbox :)\nthanks for commenting! the link's in your DMs\nIt's in your inbox! :)",
  dms: "hey! thanks for commenting :) here's the link, let me know if you have any questions!\nHey! Here you go :) any questions, just reply here",
  buttons: "Take a look\nHave a look\nHere it is",
};

export default {
  async fetch(request, env, ctx) {
    await setup(env);
    const url = new URL(request.url);
    try {
      if (url.pathname === "/webhook" && request.method === "GET") return verifyWebhook(url, env);
      if (url.pathname === "/webhook" && request.method === "POST") return receiveWebhook(request, env, ctx, url);
      if (url.pathname.startsWith("/go/")) return openLink(url, env);
      if (url.pathname === "/admin") return admin(request, env, url);
      if (url.pathname === "/") return Response.redirect(url.origin + "/admin", 302);
    } catch (e) {
      await logError(env, e?.stack || e);
      return new Response("Something went wrong", { status: 500 });
    }
    return new Response("Not found", { status: 404 });
  },

  async scheduled(event, env) {
    await setup(env);
    // Keep stored data to a minimum.
    const cutoff = Date.now() - KEEP_DAYS * DAY;
    await env.DB.prepare("DELETE FROM links WHERE sent_at < ?").bind(cutoff).run();
    await env.DB.prepare("DELETE FROM comments WHERE created_at < ?").bind(cutoff).run();
    await env.DB.prepare("DELETE FROM errors WHERE at < ?").bind(Date.now() - 14 * DAY).run();
  },
};

// ---------- Webhook ----------

async function verifyWebhook(url, env) {
  const token = await getSetting(env, "verify_token");
  const ok = url.searchParams.get("hub.mode") === "subscribe" && token && url.searchParams.get("hub.verify_token") === token;
  if (ok) await setSetting(env, "webhook_verified_at", String(Date.now()));
  return ok ? new Response(url.searchParams.get("hub.challenge")) : new Response("Forbidden", { status: 403 });
}

async function receiveWebhook(request, env, ctx, url) {
  const body = await request.text();
  const secret = await getSetting(env, "app_secret");
  if (!(await validSignature(body, request.headers.get("x-hub-signature-256"), secret))) {
    await logError(env, secret ? "A message from Meta was rejected: the App secret doesn't match. Check it on the admin page." : "A message from Meta arrived, but the App secret isn't saved yet.");
    return new Response("Bad signature", { status: 401 });
  }
  let data;
  try { data = JSON.parse(body); } catch { return new Response("Bad JSON", { status: 400 }); }
  await setSetting(env, "last_event_at", String(Date.now()));
  await setSetting(env, "last_event_body", body.slice(0, 3000)); // shown on the admin page for troubleshooting
  ctx.waitUntil(handleWebhook(data, env, url.origin).catch((e) => logError(env, e?.stack || e)));
  return new Response("OK");
}

async function handleWebhook(data, env, origin) {
  const rules = await getRules(env);
  for (const entry of data.entry || []) {
    const myId = String(entry.id);
    for (const change of entry.changes || []) {
      const v = change.value || {};
      if (data.object === "page") {
        // Facebook Page: new comments arrive on the "feed" field.
        if (change.field === "feed" && v.item === "comment" && v.verb === "add" && String(v.from?.id) !== myId) {
          // Facebook often leaves the comment text out of the notification, so look it up.
          const text = v.message ?? (await fbCommentText(env, myId, v.comment_id));
          await handleComment({ id: v.comment_id, text, fromId: v.from?.id }, facebook(env, myId), rules, env, origin);
        }
      } else if (change.field === "comments") {
        await handleComment({ id: v.id, text: v.text, fromId: v.from?.id }, instagram(env, myId), rules, env, origin);
      }
    }
  }
}

// Each platform knows how to reply publicly and how to send the private reply.
function instagram(env, myId) {
  return {
    myId,
    reply: (commentId, message) => ig(env, `/${commentId}/replies`, { message }),
    dm: (commentId, message) => ig(env, `/${myId}/messages`, { recipient: { comment_id: commentId }, message }),
  };
}

function facebook(env, pageId) {
  return {
    myId: pageId,
    reply: (commentId, message) => fb(env, pageId, `/${commentId}/comments`, { message }),
    dm: (commentId, message) => fb(env, pageId, `/${pageId}/messages`, { recipient: { comment_id: commentId }, message }),
  };
}

function findRule(text, rules) {
  for (const rule of rules) {
    if (!rule.active) continue;
    for (const kw of lines(rule.keyword.replace(/,/g, "\n"))) {
      if (new RegExp(`(^|[^\\p{L}\\p{N}])${escRe(kw)}($|[^\\p{L}\\p{N}])`, "iu").test(text)) return rule;
    }
  }
  return null;
}

async function handleComment(c, platform, rules, env, origin) {
  if (!c?.id || !c.text) return;
  if (String(c.fromId) === platform.myId) return; // ignore your own comments and replies
  const rule = findRule(c.text, rules);
  if (!rule) return;

  // Handle each comment once (Meta sometimes sends the same notification twice).
  const inserted = await env.DB.prepare("INSERT OR IGNORE INTO comments (comment_id, created_at) VALUES (?, ?)").bind(c.id, Date.now()).run();
  if (!inserted.meta.changes) return;
  await count(env, rule.id, "comments");

  const replies = lines(rule.replies);
  if (replies.length) {
    const pub = await platform.reply(c.id, pick(replies));
    if (pub.ok) await count(env, rule.id, "replies");
  }

  const text = (pick(lines(rule.dms)) || "Here's the link :)").slice(0, MAX_DM);
  const token = crypto.randomUUID();
  const button = (pick(lines(rule.buttons)) || "Open link").slice(0, MAX_BUTTON);
  let dm = await platform.dm(c.id, {
    attachment: { type: "template", payload: { template_type: "button", text, buttons: [{ type: "web_url", title: button, url: `${origin}/go/${token}` }] } },
  });
  if (!dm.ok) {
    // Fallback: plain text with the link in it.
    dm = await platform.dm(c.id, { text: `${text}\n\n${rule.link}` });
  }
  if (dm.ok) {
    await env.DB.prepare("INSERT INTO links (token, rule_id, url, sent_at, clicked_at) VALUES (?, ?, ?, ?, NULL)").bind(token, rule.id, rule.link, Date.now()).run();
    await count(env, rule.id, "dms");
  }
}

async function openLink(url, env) {
  const token = url.pathname.slice(4);
  const row = await env.DB.prepare("SELECT rule_id, url, clicked_at FROM links WHERE token = ?").bind(token).first();
  if (!row) {
    // Old or unknown link: send people to the rule's current link if we can't find it.
    const rules = await getRules(env);
    return Response.redirect(rules[0]?.link || "https://instagram.com", 302);
  }
  if (!row.clicked_at) {
    await env.DB.prepare("UPDATE links SET clicked_at = ? WHERE token = ?").bind(Date.now(), token).run();
    await count(env, row.rule_id, "clicks");
  }
  return Response.redirect(row.url, 302);
}

// ---------- Instagram API ----------

async function post(env, path, body, token, label) {
  const res = await fetch(API + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) await logError(env, `${label} said no (${res.status}) to ${path.endsWith("/messages") ? "the DM" : "the public reply"}: ${await res.clone().text()}`);
  return res;
}

async function ig(env, path, body) {
  const token = await getSetting(env, "ig_token");
  if (!token) {
    await logError(env, "Can't reply yet: the token isn't saved on the admin page.");
    return { ok: false };
  }
  return post(env, path, body, token, "Instagram");
}

// Facebook replies are sent with the Page's own token, which we get with the saved token.
async function fb(env, pageId, path, body) {
  let token = await pageToken(env, pageId, false);
  if (!token) return { ok: false };
  let res = await post(env, path, body, token, "Facebook");
  if (res.status === 401 || res.status === 400) {
    // The stored Page token may be out of date: fetch a fresh one and try once more.
    let code = 0;
    try { code = (await res.clone().json())?.error?.code; } catch {}
    if (code === 190) {
      token = await pageToken(env, pageId, true);
      if (token) res = await post(env, path, body, token, "Facebook");
    }
  }
  return res;
}

async function fbCommentText(env, pageId, commentId) {
  if (!commentId) return null;
  for (const fresh of [false, true]) {
    const token = await pageToken(env, pageId, fresh);
    if (!token) return null;
    const res = await fetch(`${API}/${commentId}?fields=message`, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data.message || null;
    if (fresh || data?.error?.code !== 190) {
      await logError(env, `Couldn't read a Facebook comment: ${data?.error?.message || res.status}`);
      return null;
    }
  }
  return null;
}

async function pageToken(env, pageId, fresh) {
  if (!fresh) {
    const cached = await getSetting(env, `page_token:${pageId}`);
    if (cached) return cached;
  }
  const token = await getSetting(env, "ig_token");
  if (!token) {
    await logError(env, "Can't reply yet: the token isn't saved on the admin page.");
    return null;
  }
  const res = await fetch(`${API}/${pageId}?fields=access_token`, { headers: { Authorization: `Bearer ${token}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    await logError(env, `Couldn't get access to the Facebook Page: ${data?.error?.message || res.status}. Give the system user your Page and make a new token.`);
    return null;
  }
  await setSetting(env, `page_token:${pageId}`, data.access_token);
  return data.access_token;
}

async function checkConnection(env) {
  const token = await getSetting(env, "ig_token");
  if (!token) return { ok: false, text: "No token saved yet." };
  try {
    const res = await fetch(`${API}/me/accounts?fields=name,instagram_business_account{id,username}`, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    if (!res.ok) return { ok: false, text: `The token doesn't work: ${data?.error?.message || res.status}` };
    const pages = data.data || [];
    const accounts = pages.map((p) => p.instagram_business_account?.username).filter(Boolean);
    if (!pages.length) return { ok: false, text: "The token works, but no Facebook Page or Instagram account is connected to it. Add them as assets to the system user and generate the token again." };
    const parts = [];
    if (accounts.length) parts.push(`Instagram @${accounts.join(", @")}`);
    parts.push(`Facebook Page ${pages.map((p) => p.name).join(", ")}`);
    return { ok: true, text: `Connected to ${parts.join(" and ")}` };
  } catch (e) {
    return { ok: false, text: `Couldn't reach Instagram: ${e}` };
  }
}

// Turns on comment notifications for every Facebook Page (and its Instagram account) the token can see.
async function subscribePages(env) {
  const token = await getSetting(env, "ig_token");
  if (!token) return "";
  try {
    const res = await fetch(`${API}/me/accounts?fields=id,name,access_token,instagram_business_account{username}`, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    const pages = (data.data || []).filter((p) => p.access_token);
    const done = [];
    for (const p of pages) {
      const r = await fetch(`${API}/${p.id}/subscribed_apps`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ subscribed_fields: "feed", access_token: p.access_token }),
      });
      await setSetting(env, `page_token:${p.id}`, p.access_token);
      if (r.ok) done.push(p.instagram_business_account ? `${p.name} and @${p.instagram_business_account.username}` : p.name);
      else await logError(env, `Couldn't turn on notifications for ${p.name}: ${await r.text()}`);
    }
    return done.length ? ` Notifications turned on for ${done.join(", ")}.` : "";
  } catch (e) {
    await logError(env, `Couldn't turn on notifications: ${e}`);
    return "";
  }
}

async function validSignature(body, header, secrets) {
  if (!header || !secrets) return false;
  const given = header.replace("sha256=", "");
  for (const secret of secrets.split(",").map((x) => x.trim()).filter(Boolean)) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
    const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (hex.length === given.length && timingSafeEqual(hex, given)) return true;
  }
  return false;
}

function timingSafeEqual(a, b) {
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- Storage ----------

let ready = false;
async function setup(env) {
  if (ready) return;
  if (!env.DB) throw new Error("The D1 database isn't connected. Add a D1 binding called DB.");
  // Older versions stored links differently. That data is short-lived, so start the table fresh.
  const { results: cols } = await env.DB.prepare("PRAGMA table_info(links)").all();
  if (cols.length && !cols.some((c) => c.name === "url")) await env.DB.prepare("DROP TABLE links").run();
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS comments (comment_id TEXT PRIMARY KEY, created_at INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS links (token TEXT PRIMARY KEY, rule_id INTEGER, url TEXT, sent_at INTEGER, clicked_at INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS errors (at INTEGER, message TEXT)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS rules (id INTEGER PRIMARY KEY AUTOINCREMENT, keyword TEXT, link TEXT, replies TEXT, dms TEXT, buttons TEXT, active INTEGER DEFAULT 1)"),
  ]);
  if (!(await getSetting(env, "verify_token"))) {
    // Make a random verify token the first time.
    await env.DB.prepare("INSERT OR IGNORE INTO settings (name, value) VALUES ('verify_token', ?)").bind("bot-" + crypto.randomUUID().replace(/-/g, "").slice(0, 16)).run();
  }
  const any = await env.DB.prepare("SELECT id FROM rules LIMIT 1").first();
  if (!any && !(await getSetting(env, "seeded"))) {
    await saveRule(env, { ...DEFAULT_RULE, active: 0 }); // example, switched off until edited
    await setSetting(env, "seeded", "1");
  }
  ready = true;
}

async function getRules(env) {
  const { results } = await env.DB.prepare("SELECT * FROM rules ORDER BY id").all();
  return results;
}

async function saveRule(env, r) {
  const vals = [r.keyword.trim(), r.link.trim(), r.replies, r.dms, r.buttons, r.active ? 1 : 0];
  if (r.id) await env.DB.prepare("UPDATE rules SET keyword=?, link=?, replies=?, dms=?, buttons=?, active=? WHERE id=?").bind(...vals, r.id).run();
  else await env.DB.prepare("INSERT INTO rules (keyword, link, replies, dms, buttons, active) VALUES (?, ?, ?, ?, ?, ?)").bind(...vals).run();
}

async function count(env, ruleId, what) {
  await env.DB.prepare("INSERT INTO counters (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1").bind(`${ruleId}:${what}`).run();
}

// Values saved on the admin page win. Secrets set in Cloudflare work too.
const ENV_FALLBACK = { ig_token: "IG_TOKEN", app_secret: "APP_SECRET", verify_token: "VERIFY_TOKEN" };
async function getSetting(env, name) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE name = ?").bind(name).first();
  return row?.value || (ENV_FALLBACK[name] && env[ENV_FALLBACK[name]]) || null;
}

async function setSetting(env, name, value) {
  await env.DB.prepare("INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value").bind(name, value).run();
}

async function logError(env, e) {
  try {
    await env.DB.prepare("INSERT INTO errors (at, message) VALUES (?, ?)").bind(Date.now(), String(e).slice(0, 1000)).run();
  } catch {}
}

// ---------- Admin page ----------

const adminPassword = (env) => env.ADMIN_PASSWORD || env.ADMIN_KEY;

function loggedIn(request, env) {
  const auth = request.headers.get("authorization") || "";
  let pass = "";
  try { pass = auth.startsWith("Basic ") ? atob(auth.slice(6)).split(":").slice(1).join(":") : ""; } catch {}
  const pw = adminPassword(env);
  return Boolean(pw) && pass.length === pw.length && timingSafeEqual(pass, pw);
}

async function admin(request, env, url) {
  if (!adminPassword(env)) return page("Almost there", `<p>Add a secret called <b>ADMIN_PASSWORD</b> to this Worker in Cloudflare (Settings, Variables and Secrets), then reload this page.</p>`);
  if (!loggedIn(request, env)) {
    return new Response("Password needed", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Comment Bot", charset="UTF-8"' } });
  }

  let notice = "";
  if (request.method === "POST") {
    // Only accept forms sent from this page.
    if (request.headers.get("origin") !== url.origin) return new Response("Forbidden", { status: 403 });
    const f = await request.formData();
    const action = f.get("do") === "delete" ? "delete_rule" : f.get("action");
    if (action === "connect") {
      for (const name of ["app_secret", "ig_token"]) {
        const v = String(f.get(name) || "").trim();
        if (v) await setSetting(env, name, v);
      }
      notice = "Saved." + (String(f.get("ig_token") || "").trim() ? await subscribePages(env) : "");
    } else if (action === "save_rule" || action === "add_rule") {
      const id = action === "save_rule" ? Number(f.get("id")) : null;
      const rule = {
        id,
        keyword: String(f.get("keyword") || "").trim(),
        link: String(f.get("link") || "").trim(),
        replies: String(f.get("replies") || "").replace(/\r/g, ""),
        dms: String(f.get("dms") || "").replace(/\r/g, ""),
        buttons: String(f.get("buttons") || "").replace(/\r/g, ""),
        active: f.get("active") === "on",
      };
      if (!rule.keyword) notice = "Please add a keyword.";
      else if (!/^https?:\/\//i.test(rule.link)) notice = "The link needs to start with https://";
      else { await saveRule(env, rule); notice = "Saved."; }
    } else if (action === "delete_rule") {
      await env.DB.prepare("DELETE FROM rules WHERE id = ?").bind(Number(f.get("id"))).run();
      notice = "Keyword deleted.";
    } else if (action === "clear_errors") {
      await env.DB.prepare("DELETE FROM errors").run();
      notice = "Errors cleared.";
    }
  }

  const [rules, conn, verify, secret, verifiedAt, lastEvent, lastBody] = await Promise.all([
    getRules(env), checkConnection(env), getSetting(env, "verify_token"), getSetting(env, "app_secret"),
    getSetting(env, "webhook_verified_at"), getSetting(env, "last_event_at"), getSetting(env, "last_event_body"),
  ]);
  const { results: counterRows } = await env.DB.prepare("SELECT name, value FROM counters").all();
  const counters = Object.fromEntries(counterRows.map((r) => [r.name, r.value]));
  const { results: errors } = await env.DB.prepare("SELECT at, message FROM errors ORDER BY at DESC LIMIT 10").all();
  const when = (ms) => (ms ? new Date(Number(ms)).toLocaleString("en-GB", { timeZone: "UTC" }) + " UTC" : "never");

  const status = (ok, text) => `<p class="status ${ok ? "ok" : "no"}">${ok ? "✓" : "•"} ${esc(text)}</p>`;
  const copy = (value) => `<div class="copy"><input readonly value="${esc(value)}"><button type="button" onclick="navigator.clipboard.writeText(this.previousElementSibling.value);this.textContent='Copied'">Copy</button></div>`;

  const ruleForm = (r, isNew) => {
    const n = (w) => counters[`${r.id}:${w}`] || 0;
    const warnDm = lines(r.dms).some((t) => t.length > MAX_DM);
    const warnBtn = lines(r.buttons).some((t) => t.length > MAX_BUTTON);
    return `<form method="post" class="card">
<input type="hidden" name="action" value="${isNew ? "add_rule" : "save_rule"}"><input type="hidden" name="id" value="${esc(r.id || "")}">
<h3>${isNew ? "Add a keyword" : esc(r.keyword)}${!isNew && !r.active ? ' <span class="small">(off)</span>' : ""}</h3>
${isNew ? "" : `<p class="small">${n("comments")} comments · ${n("replies")} public replies · ${n("dms")} DMs sent · ${n("clicks")} link clicks</p>`}
<label>Keyword<small>The word people comment. Not case sensitive. Add several, separated by commas, to make them all work.</small><input name="keyword" value="${esc(r.keyword)}" required></label>
<label>Your link<small>Where the DM button sends people.</small><input name="link" value="${esc(r.link)}" required></label>
<label>Public replies<small>One per line. One is picked at random for each comment. Leave empty for no public reply.</small><textarea name="replies" rows="5">${esc(r.replies)}</textarea></label>
<label>DM texts<small>One per line, up to ${MAX_DM} characters each. One is picked at random.</small><textarea name="dms" rows="4">${esc(r.dms)}</textarea></label>
${warnDm ? `<p class="warn">One DM text is longer than ${MAX_DM} characters and will be cut off.</p>` : ""}
<label>Button texts<small>One per line, up to ${MAX_BUTTON} characters each.</small><textarea name="buttons" rows="3">${esc(r.buttons)}</textarea></label>
${warnBtn ? `<p class="warn">One button text is longer than ${MAX_BUTTON} characters and will be cut off.</p>` : ""}
<label class="inline"><input type="checkbox" name="active" ${r.active || isNew ? "checked" : ""}> On</label>
<div class="row"><button>${isNew ? "Add keyword" : "Save"}</button>
${isNew ? "" : `<button name="do" value="delete" class="ghost" onclick="return confirm('Delete this keyword?')">Delete</button>`}</div>
</form>`;
  };

  const body = `
${notice ? `<p class="notice">${esc(notice)}</p>` : ""}
<section>
<h2>1. Connect to Meta</h2>
<p>Paste these into your Meta app, under Webhooks:</p>
<label>Callback URL</label>${copy(url.origin + "/webhook")}
<label>Verify token</label>${copy(verify)}
${status(Boolean(verifiedAt), verifiedAt ? `Meta checked the webhook (${when(verifiedAt)})` : "Meta hasn't checked the webhook yet")}
${status(Boolean(lastEvent), lastEvent ? `Last notification from Meta: ${when(lastEvent)}` : "No notifications from Meta yet")}
${lastBody ? `<details><summary class="small">Show what Meta sent last</summary><pre class="err" style="white-space:pre-wrap">${esc(lastBody)}</pre></details>` : ""}
<form method="post"><input type="hidden" name="action" value="connect">
<label>App secret<small>${secret ? "Saved. Paste a new one only to replace it." : "From your Meta app: App settings, Basic."}</small><input name="app_secret" type="password" autocomplete="off" placeholder="${secret ? "••••••••" : ""}"></label>
<label>Meta token<small>${conn.ok ? "Saved. Paste a new one only to replace it." : "The system user token from Meta Business settings (starts with EAA). It works for Instagram and Facebook."}</small><input name="ig_token" type="password" autocomplete="off" placeholder="${conn.ok ? "••••••••" : ""}"></label>
<button>Save</button></form>
${status(conn.ok, conn.text)}
</section>
<section>
<h2>2. Keywords</h2>
<p class="small">Each keyword works on both Instagram and Facebook. Tick <b>On</b> and click <b>Save</b> to switch a keyword on.</p>
${rules.some((r) => r.active) ? "" : status(false, "No keywords are switched on yet, so the bot won't reply to anything.")}
${rules.map((r) => ruleForm(r, false)).join("")}
${ruleForm({ keyword: "", link: "https://", replies: DEFAULT_RULE.replies, dms: DEFAULT_RULE.dms, buttons: DEFAULT_RULE.buttons, active: 1 }, true)}
</section>
<section>
<h2>3. Recent problems</h2>
${errors.length ? errors.map((e) => `<p class="err">${when(e.at)}: ${esc(e.message)}</p>`).join("") + `<form method="post"><input type="hidden" name="action" value="clear_errors"><button class="ghost">Clear</button></form>` : "<p>None 🎉</p>"}
</section>`;
  return page("Comment Bot", body);
}

function page(title, body) {
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;max-width:640px;margin:32px auto;padding:0 16px;color:#222;line-height:1.45}
h1{font-size:26px}h2{font-size:19px;margin-top:36px}h3{margin:0 0 4px}
label{display:block;font-weight:600;margin:14px 0 4px}label small{display:block;font-weight:400;color:#666;font-size:13px}
label.inline{display:flex;gap:8px;align-items:center}
input,textarea{width:100%;box-sizing:border-box;padding:9px;border:1px solid #ccc;border-radius:8px;font:inherit}
input[type=checkbox]{width:auto}
button{background:#222;color:#fff;border:0;border-radius:8px;padding:9px 16px;font:inherit;cursor:pointer;margin-top:12px}
button.ghost{background:#fff;color:#222;border:1px solid #ccc}
.copy{display:flex;gap:8px}.copy input{background:#f6f6f6}.copy button{margin:0}
.card{border:1px solid #e3e3e3;border-radius:12px;padding:16px;margin:14px 0}
.row{display:flex;gap:8px}.small{font-size:13px;color:#666;margin:0}
.status{margin:10px 0}.ok{color:#17733a}.no{color:#a05a00}
.notice{background:#eef8f0;border-radius:8px;padding:10px}.warn,.err{color:#a3283d;font-size:13px;word-break:break-word}
</style><h1>${esc(title)}</h1>${body}</html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
