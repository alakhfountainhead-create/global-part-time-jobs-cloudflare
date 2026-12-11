interface Env {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  ADMIN_IDS: string;
}
type TgUser = { id: number; first_name?: string; last_name?: string; username?: string };
type TgMessage = { message_id: number; from?: TgUser; chat: { id: number }; text?: string };
type TgCallback = { id: string; from: TgUser; message?: TgMessage; data?: string };
type Update = { update_id: number; message?: TgMessage; callback_query?: TgCallback };
type UserRow = { id: number; telegram_id: number; name: string; role: string; contact: string; status: string; city?: string | null; country?: string | null };

const API = (env: Env) => `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}`;

async function tg(env: Env, method: string, payload: Record<string, unknown>) {
  const r = await fetch(`${API(env)}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await r.json() as { ok: boolean; description?: string };
  if (!data.ok) console.error(`Telegram ${method} failed:`, data.description);
  return data;
}
async function send(env: Env, chat_id: number, text: string, reply_markup?: unknown) {
  return tg(env, "sendMessage", { chat_id, text, ...(reply_markup ? { reply_markup } : {}), disable_web_page_preview: true });
}
async function answerCallback(env: Env, callback_query_id: string, text = "") {
  return tg(env, "answerCallbackQuery", { callback_query_id, text });
}
function admins(env: Env) {
  return new Set(env.ADMIN_IDS.split(",").map(x => x.trim()).filter(Boolean));
}
function isAdmin(env: Env, id: number) { return admins(env).has(String(id)); }
function clean(s: string | undefined, max: number) { return (s || "").trim().slice(0, max); }
function mainMenu() {
  return { keyboard: [[{ text: "📝 Register" }, { text: "🔎 Browse jobs" }], [{ text: "➕ Post a job" }, { text: "📋 My applications" }]], resize_keyboard: true };
}
function isValidDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function activeJobWhere() {
  return "status='open' AND (expires_at IS NULL OR date(expires_at) >= date('now'))";
}
async function userByTelegram(env: Env, id: number) {
  return env.DB.prepare("SELECT * FROM users WHERE telegram_id = ?").bind(id).first<UserRow>();
}
async function adminNotify(env: Env, text: string) {
  for (const id of admins(env)) {
    try { await send(env, Number(id), text); } catch (e) { console.error(e); }
  }
}
async function setState(env: Env, id: number, state: string, data: Record<string, any> = {}) {
  await env.DB.prepare(`INSERT INTO user_states (telegram_id,state,data_json) VALUES (?,?,?)
    ON CONFLICT(telegram_id) DO UPDATE SET state=excluded.state,data_json=excluded.data_json,updated_at=CURRENT_TIMESTAMP`)
    .bind(id, state, JSON.stringify(data)).run();
}
async function getState(env: Env, id: number) {
  const row = await env.DB.prepare("SELECT state,data_json FROM user_states WHERE telegram_id=?").bind(id).first<any>();
  return row ? { state: row.state as string, data: JSON.parse(row.data_json || "{}") as Record<string, any> } : null;
}
async function clearState(env: Env, id: number) {
  await env.DB.prepare("DELETE FROM user_states WHERE telegram_id=?").bind(id).run();
}
async function startRegistration(env: Env, m: TgMessage) {
  await setState(env, m.from!.id, "reg_name");
  await send(env, m.chat.id, "Let's create your Global Part-Time Jobs profile.\n\nPlease enter your full name:");
}
async function showJobs(env: Env, m: TgMessage, mode: "local" | "all" | "country" = "local", country = "") {
  const user = await userByTelegram(env, m.from!.id);
  let query = "";
  let params: unknown[] = [];
  if (mode === "local") {
    if (!user || !user.city || !user.country) {
      return send(env, m.chat.id, "Please register first with your city and country using /register. Then use /jobs to see matching local and remote opportunities.", mainMenu());
    }
    query = `SELECT id,title,description,location,job_city,job_country,is_remote,application_deadline,expires_at FROM jobs
      WHERE ${activeJobWhere()} AND (is_remote=1 OR (lower(job_country)=lower(?) AND lower(job_city)=lower(?)) OR (job_city IS NULL AND job_country IS NULL AND (lower(location) LIKE lower(?) OR lower(location) LIKE lower(?))))
      ORDER BY id DESC LIMIT 10`;
    params = [user.country, user.city, `%${user.city}%`, `%${user.country}%`];
  } else if (mode === "country") {
    query = `SELECT id,title,description,location,job_city,job_country,is_remote,application_deadline,expires_at FROM jobs
      WHERE ${activeJobWhere()} AND (lower(job_country)=lower(?) OR is_remote=1)
      ORDER BY id DESC LIMIT 10`;
    params = [country];
  } else {
    query = `SELECT id,title,description,location,job_city,job_country,is_remote,application_deadline,expires_at FROM jobs
      WHERE ${activeJobWhere()} ORDER BY id DESC LIMIT 10`;
  }
  const { results } = await env.DB.prepare(query).bind(...params).all<any>();
  if (!results.length) return send(env, m.chat.id, "No active approved jobs found for this search. Try /jobs_all or /jobs_country, or check again later.", mainMenu());
  for (const j of results) {
    const place = j.is_remote ? `Remote${j.job_country ? ` (${j.job_country})` : ""}` : (j.job_city && j.job_country ? `${j.job_city}, ${j.job_country}` : j.location);
    const deadline = j.application_deadline ? `\nApply by: ${j.application_deadline}` : "";
    const expiry = j.expires_at ? `\nPosting expires: ${j.expires_at}` : "";
    await send(env, m.chat.id, `🌍 Job #${j.id}: ${j.title}\nLocation: ${place}${deadline}${expiry}\n\n${j.description}`,
      { inline_keyboard: [[{ text: "Apply", callback_data: `apply:${j.id}` }]] });
  }
}
async function handleText(env: Env, m: TgMessage) {
  const id = m.from!.id, chat = m.chat.id, text = clean(m.text, 4000);
  if (text === "/start") {
    await send(env, chat, "🌍 Welcome to Global Part-Time Jobs!\n\nA global platform for part-time opportunities and hiring.\n\nCommands:\n/register – create or update your profile\n/jobs – jobs matching your registered city/country + remote jobs\n/jobs_all – browse active jobs worldwide\n/jobs_country – search jobs by country\n/postjob – submit a job (verified employers)\n/myapps – view applications", mainMenu());
    return;
  }
  if (text === "📝 Register" || text === "/register") return startRegistration(env, m);
  if (text === "🔎 Browse jobs" || text === "/jobs") return showJobs(env, m, "local");
  if (text === "/jobs_all") return showJobs(env, m, "all");
  if (text === "/jobs_country") {
    await setState(env, id, "search_country");
    return send(env, chat, "Enter the country you want to search in (for example: Canada):");
  }
  if (text === "➕ Post a job" || text === "/postjob") {
    const u = await userByTelegram(env, id);
    if (!u || u.status !== "approved" || u.role !== "employer") return send(env, chat, "Only verified employers can post jobs. Register as an employer using /register and wait for admin verification.");
    await setState(env, id, "job_title");
    return send(env, chat, "Enter the job title:");
  }
  if (text === "📋 My applications" || text === "/myapps") {
    const u = await userByTelegram(env, id);
    if (!u) return send(env, chat, "Please register first using /register.");
    const { results } = await env.DB.prepare(`SELECT a.id,a.status,j.id AS job_id,j.title FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.worker_id=? ORDER BY a.id DESC LIMIT 30`).bind(u.id).all<any>();
    return send(env, chat, results.length ? results.map(a => `Job #${a.job_id}: ${a.title} — ${a.status}`).join("\n") : "You have no applications yet.", mainMenu());
  }

  // Admin commands
  if (text.startsWith("/pending")) {
    if (!isAdmin(env, id)) return send(env, chat, "Not authorized.");
    const { results } = await env.DB.prepare("SELECT telegram_id,name,role,city,country FROM users WHERE status='pending' ORDER BY id DESC LIMIT 50").all<any>();
    return send(env, chat, results.length ? results.map(u => `${u.name} | ${u.role} | ${u.city || ""}, ${u.country || ""} | Telegram ID: ${u.telegram_id}\nApprove: /approve ${u.telegram_id}`).join("\n\n") : "No pending registrations.");
  }
  if (text.startsWith("/approve")) {
    if (!isAdmin(env, id)) return send(env, chat, "Not authorized.");
    const target = Number(text.split(/\s+/)[1]);
    if (!Number.isSafeInteger(target)) return send(env, chat, "Usage: /approve TELEGRAM_USER_ID");
    const result = await env.DB.prepare("UPDATE users SET status='approved' WHERE telegram_id=?").bind(target).run();
    if (!result.meta.changes) return send(env, chat, "User not found.");
    await send(env, chat, "User approved.");
    return send(env, target, "Your Global Part-Time Jobs account is verified. You can now use the platform.");
  }
  if (text.startsWith("/jobs_pending")) {
    if (!isAdmin(env, id)) return send(env, chat, "Not authorized.");
    const { results } = await env.DB.prepare("SELECT id,title,location,application_deadline,expires_at FROM jobs WHERE status='pending' ORDER BY id DESC LIMIT 50").all<any>();
    return send(env, chat, results.length ? results.map(j => `#${j.id} ${j.title} (${j.location})\nApply by: ${j.application_deadline || "Not set"} | Expires: ${j.expires_at || "Not set"}\nApprove: /jobapprove ${j.id}`).join("\n\n") : "No pending jobs.");
  }
  if (text.startsWith("/jobapprove")) {
    if (!isAdmin(env, id)) return send(env, chat, "Not authorized.");
    const jid = Number(text.split(/\s+/)[1]);
    if (!Number.isSafeInteger(jid)) return send(env, chat, "Usage: /jobapprove JOB_ID");
    const result = await env.DB.prepare("UPDATE jobs SET status='open' WHERE id=? AND status='pending' AND (expires_at IS NULL OR date(expires_at)>=date('now'))").bind(jid).run();
    return send(env, chat, result.meta.changes ? `Job #${jid} approved and published.` : "Pending job not found or its expiry date has passed.");
  }
  if (text.startsWith("/applicants")) {
    const jid = Number(text.split(/\s+/)[1]);
    if (!Number.isSafeInteger(jid)) return send(env, chat, "Usage: /applicants JOB_ID");
    const employer = await env.DB.prepare("SELECT id FROM users WHERE telegram_id=? AND status='approved' AND role='employer'").bind(id).first<any>();
    const job = await env.DB.prepare("SELECT id FROM jobs WHERE id=? AND employer_id=?").bind(jid, employer?.id ?? -1).first<any>();
    if (!job) return send(env, chat, "You cannot view applicants for this job.");
    const { results } = await env.DB.prepare(`SELECT a.id,a.status,u.name FROM applications a JOIN users u ON u.id=a.worker_id WHERE a.job_id=? ORDER BY a.id`).bind(jid).all<any>();
    if (!results.length) return send(env, chat, "No applications yet.");
    for (const a of results) await send(env, chat, `Application #${a.id}\nApplicant: ${a.name}\nStatus: ${a.status}`, {
      inline_keyboard: [[{ text: "Accept", callback_data: `decision:accept:${a.id}` }, { text: "Reject", callback_data: `decision:reject:${a.id}` }]]
    });
    return;
  }

  const st = await getState(env, id);
  if (!st) return send(env, chat, "I didn't understand that. Use the menu or /start.", mainMenu());

  if (st.state === "reg_name") {
    if (text.length < 2) return send(env, chat, "Please enter a valid name:");
    await setState(env, id, "reg_city", { name: text.slice(0, 160) });
    return send(env, chat, "Enter your city:");
  }
  if (st.state === "reg_city") {
    if (text.length < 2) return send(env, chat, "Please enter a valid city:");
    await setState(env, id, "reg_country", { ...st.data, city: text.slice(0, 100) });
    return send(env, chat, "Enter your country:");
  }
  if (st.state === "reg_country") {
    if (text.length < 2) return send(env, chat, "Please enter a valid country:");
    await setState(env, id, "reg_role", { ...st.data, country: text.slice(0, 100) });
    return send(env, chat, "Choose your account type:", { inline_keyboard: [[
      { text: "I'm looking for work", callback_data: "role:worker" },
      { text: "I'm hiring", callback_data: "role:employer" }
    ]] });
  }
  if (st.state === "reg_contact") {
    if (text.length < 3) return send(env, chat, "Please enter a valid email, phone number, or preferred contact:");
    await env.DB.prepare(`INSERT INTO users (telegram_id,name,role,contact,status,city,country) VALUES (?,?,?,?, 'pending',?,?)
      ON CONFLICT(telegram_id) DO UPDATE SET name=excluded.name,role=excluded.role,contact=excluded.contact,status='pending',city=excluded.city,country=excluded.country`)
      .bind(id, st.data.name, st.data.role, text.slice(0, 160), st.data.city, st.data.country).run();
    await clearState(env, id);
    await send(env, chat, "Your registration has been submitted for verification. You can use the platform after admin approval.", mainMenu());
    return adminNotify(env, `New registration awaiting review:\nUser ID: ${id}\nName: ${st.data.name}\nRole: ${st.data.role}\nLocation: ${st.data.city}, ${st.data.country}\nApprove with /approve ${id}`);
  }
  if (st.state === "search_country") {
    if (text.length < 2) return send(env, chat, "Please enter a valid country name:");
    await clearState(env, id);
    return showJobs(env, m, "country", text.slice(0, 100));
  }
  if (st.state === "job_title") {
    if (text.length < 3) return send(env, chat, "Please enter a clearer job title:");
    await setState(env, id, "job_description", { title: text.slice(0, 180) });
    return send(env, chat, "Describe the job, duties, pay (if applicable), and requirements:");
  }
  if (st.state === "job_description") {
    if (text.length < 10) return send(env, chat, "Please provide a little more detail about the job:");
    await setState(env, id, "job_city", { ...st.data, description: text.slice(0, 4000) });
    return send(env, chat, "Enter the job city:");
  }
  if (st.state === "job_city") {
    if (text.length < 2) return send(env, chat, "Please enter a city (or type Remote):");
    await setState(env, id, "job_country", { ...st.data, job_city: text.slice(0, 100) });
    return send(env, chat, "Enter the job country (or type Global for a worldwide remote role):");
  }
  if (st.state === "job_country") {
    if (text.length < 2) return send(env, chat, "Please enter a country (or Global):");
    const city = String(st.data.job_city || "");
    const remote = city.toLowerCase() === "remote";
    await setState(env, id, "job_deadline", { ...st.data, job_country: text.slice(0, 100), is_remote: remote ? 1 : 0 });
    return send(env, chat, "Enter the application deadline in YYYY-MM-DD format (example: 2026-12-31):");
  }
  if (st.state === "job_deadline") {
    if (!isValidDate(text) || text < new Date().toISOString().slice(0, 10)) return send(env, chat, "Please enter a valid future date as YYYY-MM-DD (example: 2026-12-31):");
    await setState(env, id, "job_expiry", { ...st.data, application_deadline: text });
    return send(env, chat, "Enter the job posting expiry date in YYYY-MM-DD format. It must be on or after the application deadline:");
  }
  if (st.state === "job_expiry") {
    if (!isValidDate(text) || text < st.data.application_deadline) return send(env, chat, `Please enter a valid date on or after ${st.data.application_deadline}, using YYYY-MM-DD:`);
    const u = await userByTelegram(env, id);
    if (!u || u.status !== "approved" || u.role !== "employer") {
      await clearState(env, id);
      return send(env, chat, "Your verified employer account could not be found. Please contact an administrator.");
    }
    const city = String(st.data.job_city || "");
    const country = String(st.data.job_country || "");
    const remote = Number(st.data.is_remote || 0);
    const location = remote ? `Remote (${country})` : `${city}, ${country}`;
    const result = await env.DB.prepare(`INSERT INTO jobs (employer_id,title,description,location,status,job_city,job_country,is_remote,application_deadline,expires_at)
      VALUES (?,?,?,?, 'pending',?,?,?,?,?)`)
      .bind(u.id, st.data.title, st.data.description, location, city, country, remote, st.data.application_deadline, text).run();
    await clearState(env, id);
    const jid = result.meta.last_row_id;
    await send(env, chat, `Job #${jid} submitted for admin review. It will be listed after approval and hidden automatically after ${text}.`, mainMenu());
    return adminNotify(env, `Job awaiting approval: #${jid}\n${st.data.title}\nLocation: ${location}\nApplication deadline: ${st.data.application_deadline}\nPosting expiry: ${text}\nApprove with /jobapprove ${jid}`);
  }
}
async function handleCallback(env: Env, c: TgCallback) {
  const id = c.from.id, chat = c.message?.chat.id;
  const data = c.data || "";
  if (data.startsWith("role:")) {
    const st = await getState(env, id);
    if (!st || st.state !== "reg_role") return answerCallback(env, c.id, "Registration expired. Start again with /register.");
    const role = data.split(":")[1];
    if (!["worker", "employer"].includes(role)) return answerCallback(env, c.id, "Invalid account type.");
    await setState(env, id, "reg_contact", { ...st.data, role });
    if (chat) await send(env, chat, "Enter your contact details (email, phone, or preferred contact):");
    return answerCallback(env, c.id);
  }
  if (data.startsWith("apply:")) {
    const jid = Number(data.split(":")[1]);
    const worker = await env.DB.prepare("SELECT * FROM users WHERE telegram_id=? AND status='approved' AND role='worker'").bind(id).first<any>();
    const job = await env.DB.prepare(`SELECT * FROM jobs WHERE id=? AND ${activeJobWhere()} AND (application_deadline IS NULL OR date(application_deadline)>=date('now'))`).bind(jid).first<any>();
    if (!worker || !job) return answerCallback(env, c.id, "You need an approved worker profile. This job may be closed, expired, or past its application deadline.");
    try {
      await env.DB.prepare("INSERT INTO applications (job_id,worker_id,status) VALUES (?,?, 'pending')").bind(jid, worker.id).run();
    } catch {
      return answerCallback(env, c.id, "You have already applied.");
    }
    const employer = await env.DB.prepare("SELECT telegram_id FROM users WHERE id=?").bind(job.employer_id).first<any>();
    if (employer) await send(env, employer.telegram_id, `New application for job #${jid} (${job.title}). Review with /applicants ${jid}`);
    if (chat) await send(env, chat, "Your application has been submitted. Your contact details remain private until the employer accepts.");
    return answerCallback(env, c.id, "Application submitted.");
  }
  if (data.startsWith("decision:")) {
    const [, decision, appId] = data.split(":");
    if (!["accept", "reject"].includes(decision)) return answerCallback(env, c.id, "Invalid action.");
    const row = await env.DB.prepare(`SELECT a.id,a.status,j.id AS job_id,j.title,j.employer_id,u.id AS worker_id,u.telegram_id AS worker_tid,u.name AS worker_name,u.contact AS worker_contact,e.contact AS employer_contact
      FROM applications a JOIN jobs j ON j.id=a.job_id JOIN users u ON u.id=a.worker_id JOIN users e ON e.id=j.employer_id
      WHERE a.id=? AND e.telegram_id=?`).bind(Number(appId), id).first<any>();
    if (!row) return answerCallback(env, c.id, "Not authorized or application not found.");
    if (row.status !== "pending") return answerCallback(env, c.id, "This application has already been processed.");
    await env.DB.prepare("UPDATE applications SET status=? WHERE id=? AND status='pending'").bind(decision, Number(appId)).run();
    if (decision === "accept") {
      await send(env, row.worker_tid, `Your application for '${row.title}' was accepted.\nEmployer contact: ${row.employer_contact}`);
      await send(env, id, `You accepted ${row.worker_name}.\nWorker contact: ${row.worker_contact}`);
      return answerCallback(env, c.id, "Accepted. Contact details shared.");
    }
    await send(env, row.worker_tid, `Your application for '${row.title}' was not selected.`);
    return answerCallback(env, c.id, "Application rejected.");
  }
  return answerCallback(env, c.id, "Unknown action.");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") return new Response("Global Part-Time Jobs bot is running.");
    if (request.method === "GET" && url.pathname === "/health") return Response.json({ ok: true });
    if (request.method === "POST" && url.pathname === "/telegram/webhook") {
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET) return new Response("Unauthorized", { status: 401 });
      const update = await request.json() as Update;
      try {
        if (update.message?.from && update.message.text) await handleText(env, update.message);
        if (update.callback_query) await handleCallback(env, update.callback_query);
      } catch (e) {
        console.error("Update handling failed", e);
        const chat = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
        if (chat) await send(env, chat, "Sorry, something went wrong. Please try again or contact an administrator.");
      }
      return new Response("OK");
    }
    return new Response("Not found", { status: 404 });
  }
};
