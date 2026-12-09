// Matka AI cloud server. Node 18+, no dependencies.
// Serves the app, collects ONLY from sources you are authorized to read, and exposes them to the app.
// Env vars: ACCESS_KEY (required), TELEGRAM_BOT_TOKEN (optional), FEED_URLS (optional, comma separated JSON feeds you may read).
const http = require("http"), fs = require("fs"), path = require("path");
const KEY = process.env.ACCESS_KEY || "", TOKEN = process.env.TELEGRAM_BOT_TOKEN || "", PORT = process.env.PORT || 8080;
const FEEDS = (process.env.FEED_URLS || "").split(",").map(s => s.trim()).filter(Boolean);
const FILE = path.join(__dirname, "messages.json"), MAX = 20000;
let msgs = []; try { msgs = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch {}
const seen = new Set(msgs.map(m => m.id)); let offset = 0, dirty = false;
const status = { telegram: TOKEN ? "starting" : "off", feeds: FEEDS.length ? "starting" : "off", lastPoll: 0 };
const add = m => { if (!m.text || seen.has(m.id)) return; seen.add(m.id); msgs.push(m); dirty = true; if (msgs.length > MAX) msgs = msgs.slice(-MAX); };

async function telegram() {
  if (!TOKEN) return;
  const r = await (await fetch(`https://api.telegram.org/bot${TOKEN}/getUpdates?timeout=0&offset=${offset}`)).json();
  if (!r.ok) { status.telegram = "error: " + (r.description || "unknown"); return; }
  status.telegram = "ok";
  for (const u of r.result || []) {
    offset = u.update_id + 1;
    const m = u.message || u.channel_post; if (!m) continue;
    add({ id: `tg${m.chat.id}_${m.message_id}`, source: m.chat.title || m.chat.username || "telegram",
          from: m.from && (m.from.username || m.from.first_name), ts: m.date * 1000, text: m.text || m.caption });
  }
}
async function feeds() {
  for (const url of FEEDS) {
    try {
      const a = await (await fetch(url)).json();
      (Array.isArray(a) ? a : a.messages || []).forEach((x, i) => {
        const text = x.text || x.message, ts = x.ts || x.date || Date.now();
        add({ id: `f${url}${x.id || ts}${i}${(text || "").length}`, source: x.source || new URL(url).host, ts, text });
      });
      status.feeds = "ok";
    } catch (e) { status.feeds = "error: " + e.message; }
  }
}
async function tick() {
  for (const job of [telegram, feeds]) { try { await job(); } catch (e) { status[job.name] = "error: " + e.message; } }
  status.lastPoll = Date.now();
  if (dirty) { try { fs.writeFileSync(FILE, JSON.stringify(msgs)); } catch {} dirty = false; console.log(new Date().toISOString(), msgs.length, "messages"); }
}
(async () => { if (TOKEN) { try { await fetch(`https://api.telegram.org/bot${TOKEN}/deleteWebhook`); } catch {} } tick(); setInterval(tick, 20000); })();

const send = (res, code, type, body) => { res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "x-key,content-type" }); res.end(body); };
const html = () => fs.readFileSync(path.join(__dirname, "matka-ai.html"), "utf8")
  .replace("</head>", '<link rel="manifest" href="/manifest.json"><meta name="theme-color" content="#05060f"></head>');

http.createServer((req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname;
  if (req.method === "OPTIONS") return send(res, 204, "text/plain", "");
  if (p === "/healthz") return send(res, 200, "application/json", JSON.stringify({ ok: true, app: "matka-ai-collector", messages: msgs.length, keySet: !!KEY, ...status }));
  if (p === "/manifest.json") return send(res, 200, "application/json", JSON.stringify({ name: "Matka AI Research Terminal", short_name: "Matka AI", start_url: "/", display: "standalone", background_color: "#05060f", theme_color: "#05060f", icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }] }));
  if (p === "/icon.svg") return send(res, 200, "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="#05060f"/><path d="M20 70V30l30 28 30-28v40" fill="none" stroke="#39ff88" stroke-width="9" stroke-linejoin="round"/></svg>');
  if (p === "/" || p === "/index.html") return send(res, 200, "text/html; charset=utf-8", html());
  if (p.startsWith("/api/")) {
    if (!KEY) return send(res, 503, "application/json", '{"error":"Set the ACCESS_KEY environment variable"}');
    if ((u.searchParams.get("key") || req.headers["x-key"]) !== KEY) return send(res, 401, "application/json", '{"error":"bad key"}');
    if (p === "/api/messages") return send(res, 200, "application/json", JSON.stringify(msgs));
    if (p === "/api/ingest" && req.method === "POST") {
      let b = ""; req.on("data", c => { b += c; if (b.length > 1e6) req.destroy(); });
      req.on("end", () => { try {
        const a = JSON.parse(b), l = Array.isArray(a) ? a : [a]; let n = 0;
        l.forEach((x, i) => { const text = x.text || x.message, ts = x.ts || Date.now(), before = msgs.length;
          add({ id: `i${x.id || ts}${i}${(text || "").length}${(text || "").slice(0, 20)}`, source: x.source || "ingest", ts, text }); if (msgs.length > before) n++; });
        send(res, 200, "application/json", JSON.stringify({ added: n }));
      } catch { send(res, 400, "application/json", '{"error":"bad json"}'); } });
      return;
    }
  }
  send(res, 404, "text/plain", "Not found");
}).listen(PORT, () => console.log("listening on " + PORT));
