#!/usr/bin/env node
/**
 * harness.mjs: streamable-HTTP MCP client for Salesforce Hosted MCP servers.
 *
 *   node harness.mjs auth                      # OAuth auth code + PKCE, loopback on localhost:8765
 *   node harness.mjs status                    # token file state (never prints tokens)
 *   node harness.mjs tools   [--server headless-360]
 *   node harness.mjs call <tool> [--args '{"query":"..."}'] [--server headless-360]
 *   node harness.mjs scenario scenarios/<file>.json
 *
 * Common flags:
 *   --server <name>        hosted server api name (headless-360, sobject-reads, sobject-all, ...)
 *   --url <url>            full MCP URL (overrides --server)
 *   --login-url <url>      org My Domain (default: $SF_MCP_LOGIN_URL); authorize/token endpoints live here
 *   --client-id <key>      ECA consumer key (default: $SF_MCP_CLIENT_ID or ./consumer_key.txt)
 *   --token-file <path>    default ~/.config/h360-field-notes/tokens.json (mode 0600)
 *   --profile <name>       token profile, lets a restricted user have separate tokens (default "admin")
 *   --task <label>         label for call counters (scenario steps set their own)
 *   --timeout-ms <n>       per-request timeout (default 60000)
 *   --var key=value        scenario variable, used as {{key}} in scenario args (repeatable)
 *   --no-open              auth: only write the URL, never try to open it (default; the browser step opens it)
 *
 * Secrets: tokens only ever live in the token file (0600). Logs and console show Authorization as
 * "Bearer <redacted>" and token-shaped strings are masked. Nothing here contacts the server until you run a command.
 */
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, appendFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const ROOT = dirname(fileURLToPath(import.meta.url));
// Set these for your org (see README). Nothing is hard-coded.
const DEFAULT_LOGIN = process.env.SF_MCP_LOGIN_URL || "";          // e.g. https://<my-domain>.develop.my.salesforce.com
const API_BASE = (process.env.SF_MCP_API_BASE || "").replace(/\/$/, ""); // e.g. https://api.salesforce.com/platform/mcp/v1/d/<my-domain>/develop/platform
const PORT = 8765;
const REDIRECT = `http://localhost:${PORT}/callback`;
const SCOPE = "mcp_api refresh_token";

// ---------- args ----------
const argv = process.argv.slice(2);
const cmd = argv[0];
const positional = (() => { const out = []; for (let i = 1; i < argv.length; i++) { if (argv[i].startsWith("--")) { if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) i++; continue; } out.push(argv[i]); } return out; })();
function flag(name, def) { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[i + 1] : def; }
function has(name) { return argv.includes(`--${name}`); }
const opts = {
  server: flag("server", "headless-360"),
  url: flag("url"),
  loginUrl: (flag("login-url", DEFAULT_LOGIN)).replace(/\/$/, ""),
  profile: flag("profile", "admin"),
  tokenFile: flag("token-file", process.env.SF_MCP_TOKEN_FILE || resolve(homedir(), ".config/h360-field-notes/tokens.json")),
  timeoutMs: Number(flag("timeout-ms", "60000")),
  task: flag("task", "adhoc"),
  authTimeoutS: Number(flag("auth-timeout-s", "600")),
  quiet: has("quiet"),
};
function clientId() {
  const v = flag("client-id", process.env.SF_MCP_CLIENT_ID);
  if (v) return v.trim();
  const f = resolve(ROOT, "consumer_key.txt");
  if (existsSync(f)) return readFileSync(f, "utf8").trim();
  throw new Error("No consumer key. Put it in ./consumer_key.txt, set SF_MCP_CLIENT_ID, or pass --client-id.");
}
function mcpUrl() { if (opts.url) return opts.url; if (!API_BASE) throw new Error("Set SF_MCP_API_BASE or pass --url (see README)."); return `${API_BASE}/${opts.server}`; }

// ---------- redaction + logging ----------
const secrets = new Set();
function addSecret(s) { if (s && typeof s === "string" && s.length >= 12) secrets.add(s); }
function redact(s) {
  if (typeof s !== "string") return s;
  for (const sec of secrets) s = s.split(sec).join("<redacted>");
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+\/=!-]+/gi, "Bearer <redacted>");
  s = s.replace(/\b00D[A-Za-z0-9]{12,15}![A-Za-z0-9._]{20,}/g, "<redacted-session>");
  s = s.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "<redacted-jwt>");
  s = s.replace(/("?(?:access_token|refresh_token|id_token|code_verifier|client_secret|sfdcSessionId)"?\s*[:=]\s*"?)[^"&\s,}]+/gi, "$1<redacted>");
  s = s.replace(/(\bcode=)[A-Za-z0-9._%-]{12,}/g, "$1<redacted>");
  return s;
}
mkdirSync(resolve(ROOT, "logs/http"), { recursive: true });
const RUN = new Date().toISOString().replace(/[:.]/g, "-");
const LOGFILE = resolve(ROOT, `logs/http/${RUN}-${cmd || "run"}.jsonl`);
function log(kind, data) {
  const rec = { ts: new Date().toISOString(), kind, ...data };
  appendFileSync(LOGFILE, redact(JSON.stringify(rec)) + "\n");
}
const stamp = () => new Date().toLocaleTimeString("en-CA", { hour12: false, timeZone: process.env.TZ || undefined });
function say(s = "") { if (!opts.quiet) console.log(redact(s)); }
const trunc = (s, n = 300) => (s.length > n ? s.slice(0, n) + `… (+${s.length - n} chars)` : s);

// ---------- token store ----------
function loadStore() { try { return JSON.parse(readFileSync(opts.tokenFile, "utf8")); } catch { return {}; } }
function saveStore(store) {
  mkdirSync(dirname(opts.tokenFile), { recursive: true, mode: 0o700 });
  writeFileSync(opts.tokenFile, JSON.stringify(store, null, 2), { mode: 0o600 });
  chmodSync(opts.tokenFile, 0o600);
}
function getTokens() { const t = loadStore()[opts.profile]; if (t) { addSecret(t.access_token); addSecret(t.refresh_token); } return t; }
function putTokens(t) { const s = loadStore(); s[opts.profile] = t; saveStore(s); addSecret(t.access_token); addSecret(t.refresh_token); }

// ---------- OAuth (auth code + PKCE, loopback) ----------
const b64u = (b) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function tokenRequest(params) {
  const t0 = Date.now();
  const body = new URLSearchParams(params);
  const res = await fetch(`${opts.loginUrl}/services/oauth2/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text }; }
  log("oauth_token", { grant: params.grant_type, status: res.status, latency_ms: Date.now() - t0, keys: Object.keys(json), error: json.error, error_description: json.error_description, scope: json.scope, instance_url: json.instance_url });
  if (!res.ok) throw new Error(`token endpoint ${res.status}: ${json.error || ""} ${json.error_description || ""}`.trim());
  return json;
}
async function doAuth() {
  if (!opts.loginUrl) throw new Error("Set SF_MCP_LOGIN_URL or pass --login-url (your My Domain URL).");
  const cid = clientId();
  const verifier = b64u(randomBytes(48));
  const challenge = b64u(createHash("sha256").update(verifier).digest());
  const state = b64u(randomBytes(12));
  addSecret(verifier);
  const authUrl = `${opts.loginUrl}/services/oauth2/authorize?` + new URLSearchParams({ response_type: "code", client_id: cid, redirect_uri: REDIRECT, scope: SCOPE, state, code_challenge: challenge, code_challenge_method: "S256", prompt: "login" });
  const urlFile = resolve(ROOT, "logs/http-auth-url.txt");
  writeFileSync(urlFile, authUrl + "\n", { mode: 0o600 });
  let done, fail;
  const result = new Promise((res, rej) => { done = res; fail = rej; });
  const handler = (req, res) => {
    const u = new URL(req.url, `http://localhost:${PORT}`);
    if (u.pathname !== "/callback" && u.pathname !== "/oauth/callback") { res.writeHead(404).end("not found"); return; }
    const code = u.searchParams.get("code"), err = u.searchParams.get("error");
    res.writeHead(200, { "content-type": "text/html" });
    if (err) { res.end(`<h1>Authorization failed</h1><p>${err}</p>`); fail(new Error(`authorize error: ${err} ${u.searchParams.get("error_description") || ""}`)); return; }
    if (u.searchParams.get("state") !== state) { res.end("<h1>State mismatch</h1>"); fail(new Error("state mismatch")); return; }
    res.end("<h1>Authentication Successful</h1><p>You can close this tab.</p>");
    done(code);
  };
  const servers = [];
  for (const host of ["127.0.0.1", "::1"]) {
    const s = createServer(handler);
    await new Promise((ok) => { s.once("error", (e) => { say(`listen ${host}:${PORT} failed: ${e.code}`); ok(); }); s.listen(PORT, host, () => { servers.push(s); say(`[${stamp()}] listening on ${host === "::1" ? "[::1]" : host}:${PORT}`); ok(); }); });
  }
  if (!servers.length) throw new Error(`could not bind localhost:${PORT}`);
  say(`[${stamp()}] authorize URL written to logs/http-auth-url.txt (mode 0600)`);
  say(`[${stamp()}] waiting up to ${opts.authTimeoutS}s for the browser to click Allow ...`);
  const timer = setTimeout(() => fail(new Error("auth timed out")), opts.authTimeoutS * 1000);
  try {
    const code = await result;
    const tok = await tokenRequest({ grant_type: "authorization_code", code, client_id: cid, redirect_uri: REDIRECT, code_verifier: verifier });
    putTokens({ ...tok, obtained_at: Date.now(), login_url: opts.loginUrl, client_id: cid, scope_requested: SCOPE });
    say(`[${stamp()}] authorized. scope=${tok.scope || "?"} instance_url=${tok.instance_url || "?"} has_refresh=${tok.refresh_token ? "yes" : "no"}`);
    say(`[${stamp()}] tokens stored in ${opts.tokenFile} (profile "${opts.profile}", mode 0600)`);
  } finally { clearTimeout(timer); servers.forEach((s) => s.close()); }
}
async function refresh() {
  const t = getTokens();
  if (!t?.refresh_token) throw new Error(`no refresh token for profile "${opts.profile}"; run: node harness.mjs auth`);
  const tok = await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client_id || clientId() });
  putTokens({ ...t, ...tok, refresh_token: tok.refresh_token || t.refresh_token, obtained_at: Date.now() });
  counters.refreshes++;
  say(`[${stamp()}] access token refreshed`);
}

// ---------- counters ----------
const counters = { refreshes: 0, http: 0, byTask: {} };
function bump(task, key) { const t = (counters.byTask[task] ||= { explore: 0, act: 0, read: 0, other: 0, http: 0, tools: {} }); t[key]++; return t; }
const cls = (tool) => { const n = String(tool).toLowerCase().replace(/[^a-z]/g, ""); return n === "discover" ? "explore" : n === "describe" ? "explore" : /dispatch.*read/.test(n) ? "read" : n.includes("dispatch") ? "act" : "other"; };
let currentTask = opts.task;

// ---------- fetch wrapper: auth header, refresh on 401, full logging ----------
async function authedFetch(input, init = {}) {
  const url = input instanceof URL ? input.href : typeof input === "string" ? input : input.url;
  const method = (init.method || "GET").toUpperCase();
  let rpc = {}; try { if (typeof init.body === "string") rpc = JSON.parse(init.body); } catch {}
  const run = async (retry) => {
    const tok = getTokens();
    if (!tok?.access_token) throw new Error(`not authorized for profile "${opts.profile}"; run: node harness.mjs auth`);
    if (tok.login_url && tok.login_url !== opts.loginUrl) throw new Error(`safety: tokens in profile "${opts.profile}" were issued by ${tok.login_url}, not ${opts.loginUrl}; refusing to send them to ${url}`);
    const headers = new Headers(init.headers || {});
    headers.set("authorization", `Bearer ${tok.access_token}`);
    const t0 = Date.now();
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), opts.timeoutMs);
    let res;
    try { res = await fetch(url, { ...init, headers, signal: init.signal || ctl.signal }); }
    finally { clearTimeout(timer); }
    const headMs = Date.now() - t0;
    const t = bump(currentTask, "http"); counters.http++;
    const rec = { task: currentTask, http_method: method, url, rpc_method: rpc.method, rpc_id: rpc.id, tool: rpc.params?.name, status: res.status, headers_ms: headMs, req_headers: { authorization: "Bearer <redacted>", "content-type": headers.get("content-type"), accept: headers.get("accept"), "mcp-session-id": headers.get("mcp-session-id") ? "<present>" : undefined }, req_body: init.body && typeof init.body === "string" ? init.body : undefined, retry };
    if (res.status === 401 && !retry) { log("http", { ...rec, note: "401, refreshing" }); await refresh(); return run(true); }
    const ct = res.headers.get("content-type") || "";
    rec.resp_content_type = ct; rec.resp_headers = Object.fromEntries([...res.headers.entries()].filter(([k]) => /^(content-type|mcp-session-id|www-authenticate|x-|retry-after|sforce|date)/i.test(k)).map(([k, v]) => [k, /session/i.test(k) ? "<present>" : v]));
    if (method === "POST") {
      res.clone().text().then((txt) => log("http", { ...rec, total_ms: Date.now() - t0, resp_body: trunc(txt, 20000) })).catch((e) => log("http", { ...rec, total_ms: Date.now() - t0, resp_error: String(e) }));
    } else log("http", rec);
    return res;
  };
  return run(false);
}

// ---------- MCP session ----------
async function connect() {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl()), { fetch: authedFetch });
  const client = new Client({ name: "sf-mcp-http-harness", version: "1.0.0" });
  const t0 = Date.now();
  await client.connect(transport);
  log("connect", { url: mcpUrl(), latency_ms: Date.now() - t0, server: client.getServerVersion?.(), capabilities: client.getServerCapabilities?.() });
  return { client, transport, connectMs: Date.now() - t0 };
}
function textOf(r) { return (r?.content || []).map((c) => c.text ?? `[${c.type}]`).join("\n"); }
async function callTool(client, name, args, task) {
  currentTask = task || currentTask;
  const k = cls(name); const t = bump(currentTask, k); t.tools[name] = (t.tools[name] || 0) + 1;
  const t0 = Date.now(); let result, error;
  try { result = await client.callTool({ name, arguments: args || {} }, undefined, { timeout: opts.timeoutMs }); }
  catch (e) { error = e; }
  const ms = Date.now() - t0;
  const text = error ? String(error.message || error) : textOf(result);
  const isError = !!error || !!result?.isError;
  log("tool_call", { task: currentTask, tool: name, args, latency_ms: ms, isError, protocol_error: !!error, structured: result?.structuredContent, text: trunc(text, 20000) });
  return { name, args, ms, isError, protocolError: !!error, text, result };
}
function show(r, label) {
  say(`[${stamp()}] ${label || r.name}  ${r.isError ? (r.protocolError ? "PROTOCOL-ERROR" : "TOOL-ERROR") : "ok"}  ${r.ms} ms`);
  for (const l of trunc(r.text, 700).split("\n").slice(0, 12)) say("    " + l);
}
function parseJsonLoose(text) { try { return JSON.parse(text); } catch {} const i = text.indexOf("{"), j = text.lastIndexOf("}"); if (i >= 0 && j > i) { try { return JSON.parse(text.slice(i, j + 1)); } catch {} } return undefined; }
function getPath(obj, path) { return path.replace(/^\$\.?/, "").split(".").filter(Boolean).reduce((o, k) => (o == null ? o : o[/^\d+$/.test(k) ? Number(k) : k]), obj); }
function interpolate(v, vars) {
  if (typeof v === "string") { const m = v.match(/^\{\{(\w+)\}\}$/); if (m) return vars[m[1]]; return v.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] ?? `{{${k}}}`)); }
  if (Array.isArray(v)) return v.map((x) => interpolate(x, vars));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, interpolate(x, vars)]));
  return v;
}

// ---------- commands ----------
async function main() {
  if (!cmd || ["-h", "--help", "help"].includes(cmd)) { console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0].replace(/^\/\*\*?|^ \* ?/gm, "")); return; }
  say(`harness-http · ${new Date().toLocaleString("en-CA", { timeZone: process.env.TZ || undefined, hour12: false })} · profile ${opts.profile}`);
  if (cmd === "auth") return doAuth();
  if (cmd === "status") {
    const t = loadStore()[opts.profile];
    if (!t) return say("no tokens for this profile. Run: node harness.mjs auth");
    const mode = (statSync(opts.tokenFile).mode & 0o777).toString(8);
    return say(`token file ${opts.tokenFile} mode ${mode}; profile ${opts.profile}: access=${t.access_token ? "present" : "missing"} refresh=${t.refresh_token ? "present" : "missing"} scope=${t.scope} obtained ${new Date(t.obtained_at).toISOString()}`);
  }
  if (cmd === "tools") {
    const { client, connectMs } = await connect();
    say(`[${stamp()}] connected to ${mcpUrl()} in ${connectMs} ms`);
    const t0 = Date.now(); const l = await client.listTools(); const ms = Date.now() - t0;
    log("tools_list", { latency_ms: ms, tools: l.tools });
    say(`[${stamp()}] tools/list: ${l.tools.length} tools, ${ms} ms`);
    for (const t of l.tools) say(`  - ${t.name}  ${JSON.stringify(t.annotations || {})}`);
    writeFileSync(resolve(ROOT, `logs/http-tools-${opts.profile}-${opts.url ? "custom" : opts.server}.json`), redact(JSON.stringify(l.tools, null, 2)));
    return client.close();
  }
  if (cmd === "resources") {
    const { client } = await connect();
    const caps = client.getServerCapabilities() || {};
    say(`server capabilities: ${JSON.stringify(caps)}`);
    if (caps.resources) { const l = await client.listResources(); log("resources_list", { resources: l.resources }); say(`resources/list: ${l.resources.length}`); for (const r of l.resources) say(`  - ${r.uri}  ${r.mimeType || ""}  ${r.name || ""}`);
      try { const t = await client.listResourceTemplates(); say(`resource templates: ${t.resourceTemplates.length}`); for (const r of t.resourceTemplates) say(`  - ${r.uriTemplate}`); } catch (e) { say(`templates: ${e.message}`); } }
    for (const uri of positional) { const t0 = Date.now(); try { const r = await client.readResource({ uri }); const txt = r.contents.map((c) => c.text || `[blob ${c.mimeType} ${c.blob?.length}]`).join("\n"); log("resource_read", { uri, latency_ms: Date.now() - t0, mimeTypes: r.contents.map((c) => c.mimeType), size: txt.length, text: trunc(txt, 20000) }); say(`read ${uri}: ${r.contents.map((c) => c.mimeType).join(",")} ${txt.length} chars ${Date.now() - t0} ms`); say("    " + trunc(txt.replace(/\s+/g, " "), 400)); } catch (e) { say(`read ${uri}: ERROR ${e.message}`); } }
    if (caps.prompts) { const p = await client.listPrompts(); log("prompts_list", { prompts: p.prompts }); say(`prompts/list: ${p.prompts.length}`); for (const x of p.prompts) say(`  - ${x.name}: ${trunc(x.description || "", 160)}`); }
    return client.close();
  }
  if (cmd === "call") {
    const tool = positional[0]; if (!tool) throw new Error("usage: call <tool> [--args json]");
    const args = JSON.parse(flag("args", "{}"));
    const { client } = await connect();
    const r = await callTool(client, tool, args, opts.task); show(r);
    await client.close(); return summary();
  }
  if (cmd === "scenario") {
    const file = positional[0]; if (!file) throw new Error("usage: scenario <file.json>");
    const sc = JSON.parse(readFileSync(resolve(file), "utf8"));
    const cliVars = Object.fromEntries(argv.flatMap((a, i) => (a === "--var" && argv[i + 1] ? [argv[i + 1].split(/=(.*)/s).slice(0, 2)] : [])));
    const vars = { ...(sc.vars || {}), ...cliVars }; const results = [];
    say(`scenario: ${sc.name || file}  (${sc.steps.length} steps)`);
    const sessions = {};
    for (const st of sc.steps) {
      const server = st.server || sc.server || opts.server;
      if (st.sleepMs) { await new Promise((r) => setTimeout(r, st.sleepMs)); continue; }
      if (!sessions[server]) { opts.server = server; if (sc.url && !st.server) opts.url = sc.url; sessions[server] = await connect(); say(`[${stamp()}] connected: ${server} (${sessions[server].connectMs} ms)`); }
      say(`\n── ${st.id}  task=${st.task || sc.name}  server=${server}${st.note ? "  // " + st.note : ""}`);
      const args = interpolate(st.args || {}, vars);
      say(`   ${st.tool} ${trunc(JSON.stringify(args), 260)}`);
      const r = await callTool(sessions[server].client, st.tool, args, `${st.task || sc.name}`);
      show(r, `${st.id}`);
      const expected = st.expect || "ok"; const verdict = (expected === "error") === r.isError ? "as-expected" : "UNEXPECTED";
      say(`   expect=${expected} → ${verdict}`);
      if (st.save) { const j = parseJsonLoose(r.text); for (const [k, p] of Object.entries(st.save)) { vars[k] = j ? getPath(j, p) : undefined; say(`   saved ${k}=${vars[k] === undefined ? "(not found)" : trunc(String(vars[k]), 80)}`); } }
      results.push({ id: st.id, task: st.task || sc.name, server, tool: st.tool, isError: r.isError, expected, verdict, ms: r.ms, text: trunc(r.text, 4000) });
    }
    await Promise.all(Object.values(sessions).map((s) => s.client.close().catch(() => {})));
    writeFileSync(resolve(ROOT, `logs/http-scenario-${RUN}.json`), redact(JSON.stringify({ scenario: sc.name, results }, null, 2)));
    return summary();
  }
  throw new Error(`unknown command ${cmd}`);
}
function summary() {
  const out = { run: RUN, http_requests: counters.http, token_refreshes: counters.refreshes, by_task: counters.byTask };
  writeFileSync(resolve(ROOT, `logs/http-counters-${RUN}.json`), JSON.stringify(out, null, 2));
  say(`\ncall counters (explore = discover+describe, act = dispatch, read = dispatch_readonly):`);
  for (const [task, t] of Object.entries(counters.byTask)) say(`  ${task.padEnd(34)} explore ${t.explore}  act ${t.act}  read ${t.read}  other ${t.other}  http ${t.http}`);
  say(`  total HTTP requests ${counters.http}, token refreshes ${counters.refreshes}`);
}
main().then(() => process.exit(0)).catch((e) => { log("fatal", { error: String(e.message || e) }); console.error(redact(`ERROR: ${e.message || e}`)); process.exit(1); });
