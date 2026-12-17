#!/usr/bin/env node
/**
 * Twilio → Dial migration inventory.
 *
 * Reads a Twilio account and writes `twilio-inventory.csv`, one spreadsheet-ready
 * file describing what is on it: the numbers and what they
 * can do, how they are wired today, how much every Twilio product on the account
 * is used, and the registrations behind that traffic.
 *
 * It reports, it does not advise. Customers run this against their own account
 * and send back the result, so everything here is a fact read from Twilio —
 * no recommendations, no pricing, no judgement about what should move.
 *
 * Three properties are deliberate, because the people running this are handing a
 * script their production telecom credentials:
 *
 *   - **Zero dependencies.** Node 18+ and nothing else, so the whole thing can
 *     be read top to bottom before it runs.
 *   - **Read-only.** Every request below is a GET. There is no code path in this
 *     file that creates, updates, or deletes anything in a Twilio account.
 *   - **No message content, no secrets.** Messages and recordings are never
 *     read into the file, and passwords or tokens embedded in webhook URLs are
 *     masked (see safeUrl). The business details submitted for 10DLC (legal
 *     name, tax ID, address, contact people) are included, because registering
 *     again needs them.
 *
 * Nothing fails silently: anything Twilio would not let the script read is
 * listed as "couldn't read", so an empty section really means there are none.
 *
 * Usage:
 *   node inventory.mjs [--account SID] [--per-number] [--out FILE]
 */

import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

/**
 * Load `.env` next to this script. Node only reads one automatically when it is
 * started with --env-file, and the documented way to run this is a bare
 * `node inventory.mjs` — so parse it here rather than making the README carry a
 * flag. Real environment variables always win, so exporting a value overrides
 * the file. Deliberately tiny: no dependency is worth adding for this.
 */
function loadDotEnv(path = new URL(".env", import.meta.url)) {
  if (!existsSync(path)) return;
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadDotEnv();

// The headline traffic shown in the terminal. Every other category with usage is
// collected too; these are just the ones worth a line of their own.
const TRAFFIC_CATEGORIES = [
  "sms-inbound",
  "sms-outbound",
  "mms-inbound",
  "mms-outbound",
  "calls-inbound",
  "calls-outbound",
];

// Categories already covered by the traffic and numbers sections. Whatever is
// left is another Twilio product the account uses.
const COVERED_CATEGORIES = /^(sms|mms|calls|phonenumbers)(-|$)|^totalprice$/;

// ── CLI ────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const opts = { perNumber: false, out: "twilio-inventory.csv", maxScan: 50000, account: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--per-number") opts.perNumber = true;
    else if (arg === "--out") opts.out = argv[++i];
    else if (arg === "--max-scan") opts.maxScan = Number(argv[++i]);
    else if (arg === "--account") opts.account = argv[++i];
    else if (arg === "--help" || arg === "-h") {
      console.log(`Twilio → Dial migration inventory (read-only)

  --per-number    Also count messages/calls per number (slow; see README)
  --max-scan N    Cap records scanned by --per-number (default 50000)
  --account SID   Inventory one subaccount only; keep your own credentials in .env
  --out FILE      Output path (default twilio-inventory.csv)
`);
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }
  return opts;
}

// ── Twilio HTTP ────────────────────────────────────────────────────────────

/** Ask in the terminal. A hidden answer isn't shown while it is typed or pasted. */
function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
    const rl = createInterface({ input: process.stdin, output: hidden ? silent : process.stdout, terminal: true });
    rl.on("SIGINT", () => process.exit(130));
    if (hidden) process.stdout.write(question);
    rl.question(hidden ? "" : question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer.trim());
    });
  });
}

/**
 * Credentials. The account's auth token reads everything, subaccounts included.
 * An API key also works, but Twilio doesn't let one read subaccounts. Whatever
 * isn't set in the environment or `.env` is asked for, used in memory, and not
 * saved anywhere.
 */
async function credentials() {
  const canAsk = process.stdin.isTTY && process.stdout.isTTY;
  const { TWILIO_AUTH_TOKEN: token, TWILIO_API_KEY: apiKey, TWILIO_API_SECRET: apiSecret } = process.env;

  const accountSid = process.env.TWILIO_ACCOUNT_SID || (canAsk ? await ask("  Twilio Account SID (AC…): ") : "");
  if (accountSid && !/^AC[0-9a-f]{32}$/i.test(accountSid)) {
    console.error("The Account SID should be AC followed by 32 characters.");
    process.exit(1);
  }

  let user = accountSid;
  let secret = token;
  if (!secret && apiKey && apiSecret) [user, secret] = [apiKey, apiSecret];
  if (!secret && accountSid && canAsk) secret = await ask("  Twilio Auth Token (hidden, not saved): ", { hidden: true });

  if (!accountSid || !secret) {
    console.error("Missing credentials: the Twilio Account SID and Auth Token are both needed.");
    process.exit(1);
  }
  return { accountSid, auth: basicAuth(user, secret) };
}

let AUTH_HEADER = "";

const basicAuth = (user, secret) => "Basic " + Buffer.from(`${user}:${secret}`).toString("base64");

/**
 * Twilio only shows some products (Messaging Services, 10DLC, SIP trunks,
 * bundles and others) to the account that owns them, so a subaccount's have to be
 * read with that subaccount's own auth token. Twilio includes those tokens when
 * the parent reads its account list. They are held here, in memory, used for the
 * GETs in this file, and never printed or written out.
 */
const subaccountTokens = new Map();
const actingAs = new AsyncLocalStorage();

/** Run `read` signed in as a subaccount. */
function asSubaccount(sid, read) {
  const token = subaccountTokens.get(sid);
  if (!token) throw new TwilioError(403, `No token available for ${sid}`);
  return actingAs.run(basicAuth(sid, token), read);
}

/** Carries the HTTP status so a failed read can be explained in plain words. */
class TwilioError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function reasonFor(err) {
  if (err.status === 401 || err.status === 403) return "these credentials don't have access to it";
  if (err.status === 404) return "not available on this account";
  if (err.status) return `Twilio returned an error (${err.status})`;
  return "no usable response from Twilio";
}

/** What was read and what wasn't; written out with the inventory. */
const coverage = [];

/** Read one section. A failure is recorded and the rest of the run continues. */
async function collect(section, read, fallback = []) {
  process.stderr.write(`  … ${section.toLowerCase()}\n`);
  try {
    const value = await read();
    coverage.push({ section, status: "read", detail: null });
    return value;
  } catch (err) {
    coverage.push({ section, status: "couldn't read", detail: reasonFor(err) });
    return fallback;
  }
}

const wasRead = (section) => coverage.some((c) => c.section === section && c.status === "read");

/**
 * The only function in this file that talks to the network. It sends GET
 * requests, and only to Twilio, so the credentials can't change anything or go
 * anywhere else.
 */
async function twilioGet(url, { tolerate404 = false } = {}) {
  const { protocol, hostname } = new URL(url);
  if (protocol !== "https:" || !hostname.endsWith(".twilio.com")) throw new Error(`Not a Twilio address: ${hostname}`);

  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method: "GET",
        redirect: "error",
        headers: { Authorization: actingAs.getStore() || AUTH_HEADER, Accept: "application/json" },
      });
    } catch (err) {
      // A dropped connection; long runs see a few.
      if (attempt >= 3) throw err;
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }

    // Twilio rate-limits with 429, and 5xx is usually momentary; back off and retry.
    if ((res.status === 429 && attempt < 5) || (res.status >= 500 && attempt < 2)) {
      const wait = Number(res.headers.get("retry-after") || 2) * 1000 * (attempt + 1);
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    if (res.status === 404 && tolerate404) return null;
    if (res.status === 401 || res.status === 403) {
      throw new TwilioError(
        res.status,
        `Twilio rejected the credentials (${res.status}). Check TWILIO_ACCOUNT_SID and the key/token, ` +
          `and that the key belongs to this account.`,
      );
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new TwilioError(res.status, `GET ${url} failed: ${res.status} ${res.statusText} ${body.slice(0, 300)}`);
    }
    return res.json();
  }
}

/**
 * Twilio has two pagination dialects: the 2010-04-01 API returns a
 * `next_page_uri` path, while the newer versioned APIs return
 * `meta.next_page_url` plus `meta.key`. Handle both so callers don't care.
 */
async function twilioList(url, resourceKey, { limit = Infinity, tolerate404 = false } = {}) {
  const out = [];
  let next = url;
  while (next && out.length < limit) {
    const page = await twilioGet(next, { tolerate404 });
    if (!page) return out;

    const key = page.meta?.key || resourceKey;
    const items = page[key];
    if (!Array.isArray(items)) throw new Error(`Unexpected response from ${url}`);
    out.push(...items);

    const rawNext = page.meta?.next_page_url ?? page.next_page_uri ?? null;
    if (!rawNext) break;
    next = rawNext.startsWith("http") ? rawNext : `https://api.twilio.com${rawNext}`;
  }
  return out.slice(0, limit);
}

// ── Helpers ────────────────────────────────────────────────────────────────

const A = (sid) => `https://api.twilio.com/2010-04-01/Accounts/${sid}`;

/**
 * The usage window always starts at the account's creation date — a migration
 * wants the whole history, not a trailing window, and Twilio dates the account
 * for us. Twilio returns RFC-2822 ("Tue, 18 Aug 2020 20:04:00 +0000"); the
 * Usage API wants YYYY-MM-DD.
 */
function toStartDate(twilioDate) {
  const parsed = new Date(twilioDate);
  if (Number.isNaN(parsed.getTime())) {
    // Never seen in practice, but a bad date shouldn't lose the whole run —
    // 2008 predates Twilio itself, so it can only over-collect.
    return "2008-01-01";
  }
  parsed.setUTCDate(1);
  return parsed.toISOString().slice(0, 10);
}

/** Twilio reports country via the number itself; derive an ISO-ish hint. */
function countryOf(num) {
  if (typeof num !== "string" || !num.startsWith("+")) return "unknown";
  if (num.startsWith("+1")) return "US/CA";
  return "non-US";
}

/**
 * Webhook URLs can carry credentials: `https://user:pass@host/…` or `?token=…`.
 * Keep where the URL points and the parameter names, mask the values.
 */
function safeUrl(raw) {
  if (!raw) return null;
  const masked = String(raw)
    .replace(/#.*$/, "")
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?]*@/i, "$1***@")
    .replace(/^(sips?:[^:@;?]+):[^@]*@/i, "$1:***@");
  const q = masked.indexOf("?");
  if (q === -1) return masked;
  const params = masked.slice(q + 1).split("&").filter(Boolean);
  return masked.slice(0, q) + "?" + params.map((p) => (p.includes("=") ? p.slice(0, p.indexOf("=")) + "=***" : "***")).join("&");
}

function sum(rows, field) {
  return rows.reduce((t, r) => t + (Number(r[field]) || 0), 0);
}

// ── Collectors ─────────────────────────────────────────────────────────────

async function fetchAccount(sid) {
  const acct = await twilioGet(`${A(sid)}.json`);
  if (acct.auth_token) subaccountTokens.set(acct.sid, acct.auth_token);
  return {
    sid: acct.sid,
    friendlyName: acct.friendly_name,
    status: acct.status,
    type: acct.type, // "Trial" or "Full"
    dateCreated: acct.date_created,
  };
}

async function fetchSubaccounts(sid) {
  const accounts = await twilioList(
    `https://api.twilio.com/2010-04-01/Accounts.json?PageSize=1000`,
    "accounts",
  );
  for (const a of accounts) if (a.auth_token) subaccountTokens.set(a.sid, a.auth_token);
  return accounts
    .filter((a) => a.sid !== sid)
    .map((a) => ({ sid: a.sid, friendlyName: a.friendly_name, status: a.status }));
}

async function fetchNumbers(sid) {
  const numbers = await twilioList(`${A(sid)}/IncomingPhoneNumbers.json?PageSize=1000`, "incoming_phone_numbers");
  return numbers.map((n) => ({
    accountSid: sid,
    sid: n.sid,
    number: n.phone_number,
    country: countryOf(n.phone_number),
    friendlyName: n.friendly_name,
    capabilities: {
      voice: !!n.capabilities?.voice,
      sms: !!n.capabilities?.sms,
      mms: !!n.capabilities?.mms,
      fax: !!n.capabilities?.fax,
    },
    // How the number is wired today. Each of these is a behavior that has to be
    // re-expressed on Dial — a TwiML URL becomes an inbound agent instruction,
    // an SMS webhook becomes a Dial webhook subscription.
    voiceUrl: safeUrl(n.voice_url),
    voiceApplicationSid: n.voice_application_sid || null,
    smsUrl: safeUrl(n.sms_url),
    smsApplicationSid: n.sms_application_sid || null,
    statusCallback: safeUrl(n.status_callback),
    messagingServiceSid: n.messaging_service_sid || null,
    trunkSid: n.trunk_sid || null,
    emergencyStatus: n.emergency_status || null,
    hasAddress: !!n.address_sid,
    bundleSid: n.bundle_sid || null,
    dateCreated: n.date_created,
  }));
}

async function fetchShortCodes(sid) {
  const codes = await twilioList(`${A(sid)}/SMS/ShortCodes.json?PageSize=1000`, "short_codes");
  return codes.map((c) => ({
    accountSid: sid,
    sid: c.sid,
    shortCode: c.short_code,
    friendlyName: c.friendly_name,
    smsUrl: safeUrl(c.sms_url),
  }));
}

/**
 * Usage for one scope.
 *
 * Twilio's Usage API defaults to `IncludeSubaccounts=true`, so a parent
 * account's usage silently contains every subaccount's traffic — while
 * IncomingPhoneNumbers, Calls and Messages on the same account are parent-only.
 * Left at the default, the inventory reports numbers for one account and
 * traffic for hundreds, and running it per subaccount then double-counts.
 * So the parameter is always sent explicitly, and both scopes are collected
 * when subaccounts exist.
 */
async function fetchUsage(sid, startDate, includeSubaccounts) {
  const byCategory = Object.fromEntries(TRAFFIC_CATEGORIES.map((c) => [c, []]));

  // No Category filter: Twilio then returns every product it meters, so nothing
  // depends on this script knowing a product's name in advance.
  const rows = await twilioList(
    `${A(sid)}/Usage/Records/Monthly.json?StartDate=${startDate}` +
      `&IncludeSubaccounts=${includeSubaccounts ? "true" : "false"}&PageSize=1000`,
    "usage_records",
  );
  for (const r of rows) {
    (byCategory[r.category] ??= []).push({
      month: r.start_date?.slice(0, 7),
      count: Number(r.count) || 0,
      usage: Number(r.usage) || 0,
      usageUnit: r.usage_unit,
      price: Number(r.price) || 0,
      priceUnit: r.price_unit,
    });
  }
  // Twilio also returns the hundreds of categories an account never touched.
  for (const [category, months] of Object.entries(byCategory)) {
    const used = months.filter((m) => m.count || m.usage || m.price);
    if (used.length || TRAFFIC_CATEGORIES.includes(category)) byCategory[category] = used;
    else delete byCategory[category];
  }

  // Roll the monthly rows into totals and a per-month average, which is what a
  // quote is actually built from.
  // Only months with activity are kept, so the denominator is the number of
  // months observed, not the number requested. It's reported
  // alongside the average so a sparse account doesn't read as a busy one.
  const totals = {};
  for (const [category, rows] of Object.entries(byCategory)) {
    const observedMonths = rows.length || 1;
    totals[category] = {
      monthsObserved: rows.length,
      totalCount: sum(rows, "count"),
      totalUsage: Number(sum(rows, "usage").toFixed(2)),
      usageUnit: rows[0]?.usageUnit ?? null,
      totalPrice: Number(sum(rows, "price").toFixed(2)),
      priceUnit: rows[0]?.priceUnit ?? null,
      avgMonthlyCount: Math.round(sum(rows, "count") / observedMonths),
      avgMonthlyUsage: Number((sum(rows, "usage") / observedMonths).toFixed(2)),
    };
  }

  return { since: startDate, includesSubaccounts: includeSubaccounts, monthly: byCategory, totals };
}

async function fetchMessagingServices(sid) {
  const services = await twilioList(
    "https://messaging.twilio.com/v1/Services?PageSize=1000",
    "services",
  );

  const out = [];
  for (const s of services) {
    // Each Messaging Service carries at most one A2P campaign; 404 means none.
    let campaignsRead = true;
    const campaigns = await twilioList(
      `https://messaging.twilio.com/v1/Services/${s.sid}/Compliance/Usa2p?PageSize=50`,
      "compliance",
      { tolerate404: true },
    ).catch(() => {
      campaignsRead = false;
      return [];
    });

    out.push({
      accountSid: sid,
      sid: s.sid,
      campaignsRead,
      friendlyName: s.friendly_name,
      inboundRequestUrl: safeUrl(s.inbound_request_url),
      statusCallback: safeUrl(s.status_callback),
      useInboundWebhookOnNumber: !!s.use_inbound_webhook_on_number,
      campaigns: campaigns.map((c) => ({
        sid: c.sid,
        brandRegistrationSid: c.brand_registration_sid,
        status: c.campaign_status,
        useCase: c.us_app_to_person_usecase,
        description: c.description,
        messageFlow: c.message_flow,
        messageSamples: c.message_samples || [],
        optInKeywords: c.opt_in_keywords || [],
        optInMessage: c.opt_in_message,
        optOutKeywords: c.opt_out_keywords || [],
        optOutMessage: c.opt_out_message,
        helpKeywords: c.help_keywords || [],
        helpMessage: c.help_message,
        hasEmbeddedLinks: c.has_embedded_links,
        hasEmbeddedPhone: c.has_embedded_phone,
        subscriberOptIn: c.subscriber_opt_in,
        ageGated: c.age_gated,
        directLending: c.direct_lending,
        campaignId: c.campaign_id,
        errors: c.errors?.length ? JSON.stringify(c.errors) : null,
      })),
    });
  }
  return out;
}

async function fetchBrands(sid) {
  const brands = await twilioList(
    "https://messaging.twilio.com/v1/a2p/BrandRegistrations?PageSize=1000",
    "data",
  );

  return brands.map((b) => ({
    accountSid: sid,
    sid: b.sid,
    status: b.status,
    brandType: b.brand_type,
    identityStatus: b.identity_status,
    failureReason: b.failure_reason || null,
    brandScore: b.brand_score ?? null,
    taxExemptStatus: b.tax_exempt_status || null,
    governmentEntity: b.government_entity ?? null,
    russell3000: b.russell_3000 ?? null,
    tcrId: b.tcr_id || null,
    customerProfileSid: b.customer_profile_bundle_sid || null,
    a2pProfileSid: b.a2p_profile_bundle_sid || null,
  }));
}

/**
 * The business details behind a 10DLC brand, as they were submitted to Twilio.
 *
 * A brand points at profiles in Trust Hub, and each profile is made of items:
 * the business, its contact people, its address. Which fields an item has
 * depends on its type, so every field is kept, one per row, rather than only
 * the ones this script knows by name. Profiles not used by a brand are kept too.
 */
async function fetchBusinessDetails(sid) {
  const base = "https://trusthub.twilio.com/v1";
  const out = [];
  for (const kind of ["CustomerProfiles", "TrustProducts"]) {
    for (const p of await twilioList(`${base}/${kind}?PageSize=50`, "results")) {
      const add = (item, itemSid, fields) => {
        for (const [field, value] of Object.entries(fields)) {
          if (value === null || value === undefined || value === "") continue;
          out.push({
            accountSid: sid, profileSid: p.sid, profileName: p.friendly_name, profileStatus: p.status, item, itemSid, field,
            value: typeof value === "object" ? JSON.stringify(value) : value,
          });
        }
      };
      add("profile", p.sid, { notification_email: p.email, valid_until: p.valid_until });

      // One unreadable item is marked as such; the rest of the profile is kept.
      const tryRead = async (item, itemSid, read) => {
        try {
          await read();
        } catch {
          out.push({ accountSid: sid, profileSid: p.sid, profileName: p.friendly_name, profileStatus: p.status, item, itemSid, field: "couldn't read", value: null, unread: true });
        }
      };
      await tryRead("profile", p.sid, async () => {
        for (const { object_sid: id } of await twilioList(`${base}/${kind}/${p.sid}/EntityAssignments?PageSize=50`, "results")) {
          if (id.startsWith("BU")) add("linked profile", id, { profile_sid: id });
          else if (id.startsWith("IT")) {
            await tryRead("end user", id, async () => {
              const user = await twilioGet(`${base}/EndUsers/${id}`);
              add(user.type, id, user.attributes || {});
            });
          } else if (id.startsWith("RD")) {
            await tryRead("supporting document", id, async () => {
              const doc = await twilioGet(`${base}/SupportingDocuments/${id}`);
              add(doc.type, id, doc.attributes || {});
              for (const addressSid of new Set(JSON.stringify(doc.attributes || {}).match(/AD[0-9a-f]{32}/gi) || [])) {
                await tryRead("address", addressSid, async () => {
                  const a = await twilioGet(`${A(sid)}/Addresses/${addressSid}.json`);
                  add("address", addressSid, {
                    customer_name: a.customer_name, street: a.street, street_secondary: a.street_secondary,
                    city: a.city, region: a.region, postal_code: a.postal_code, iso_country: a.iso_country,
                  });
                });
              }
            });
          } else add("other item", id, { sid: id });
        }
      });
    }
  }
  return out;
}

async function fetchTrunks(sid) {
  const base = "https://trunking.twilio.com/v1/Trunks";
  const trunks = await twilioList(`${base}?PageSize=100`, "trunks");
  const out = [];
  for (const t of trunks) {
    const list = (path, key) => twilioList(`${base}/${t.sid}/${path}?PageSize=100`, key);
    const origination = await list("OriginationUrls", "origination_urls");
    out.push({
      accountSid: sid,
      sid: t.sid,
      friendlyName: t.friendly_name,
      domainName: t.domain_name || null,
      secure: !!t.secure,
      recording: t.recording?.mode || null,
      transferMode: t.transfer_mode || null,
      disasterRecoveryUrl: safeUrl(t.disaster_recovery_url),
      originationUrls: origination.map((o) => safeUrl(o.sip_url)),
      numbers: (await list("PhoneNumbers", "phone_numbers")).length,
      credentialLists: (await list("CredentialLists", "credential_lists")).length,
      ipAccessControlLists: (await list("IpAccessControlLists", "ip_access_control_lists")).length,
    });
  }
  return out;
}

async function fetchBundles(sid) {
  const base = "https://numbers.twilio.com/v2/RegulatoryCompliance";
  const bundles = await twilioList(`${base}/Bundles?PageSize=100`, "results");
  // The country and number type live on the regulation, not the bundle.
  const regulations = new Map();
  for (const sid of new Set(bundles.map((b) => b.regulation_sid).filter(Boolean))) {
    regulations.set(sid, await twilioGet(`${base}/Regulations/${sid}`, { tolerate404: true }));
  }
  return bundles.map((b) => ({
    accountSid: sid,
    sid: b.sid,
    name: b.friendly_name,
    status: b.status,
    country: regulations.get(b.regulation_sid)?.iso_country || null,
    numberType: regulations.get(b.regulation_sid)?.number_type || null,
    validUntil: b.valid_until || null,
  }));
}

/**
 * Other things set up on the account: one row each, with only what identifies
 * the item. `scoped` ones have the account in the URL, so the parent's credentials
 * can read them for a subaccount; the rest need the subaccount's own token.
 */
const OTHER_SETUP = [
  { section: "TwiML apps", key: "applications", scoped: "Applications.json",
    row: (x) => ({ sid: x.sid, name: x.friendly_name, detail: safeUrl(x.voice_url) || safeUrl(x.sms_url) }) },
  { section: "SIP domains", key: "domains", scoped: "SIP/Domains.json",
    row: (x) => ({ sid: x.sid, name: x.domain_name, detail: safeUrl(x.voice_url) }) },
  // Country only. The address submitted for 10DLC is in its own section.
  { section: "Addresses", key: "addresses", scoped: "Addresses.json",
    row: (x) => ({ sid: x.sid, name: null, detail: x.iso_country }) },
  { section: "Verified caller IDs", key: "outgoing_caller_ids", scoped: "OutgoingCallerIds.json",
    row: (x) => ({ sid: x.sid, name: x.phone_number, detail: null }) },
  { section: "WhatsApp senders", key: "senders", url: "https://messaging.twilio.com/v2/Channels/Senders?Channel=whatsapp&PageSize=100",
    row: (x) => ({ sid: x.sid, name: x.sender_id, detail: x.status }) },
  { section: "Toll-free verifications", key: "verifications", url: "https://messaging.twilio.com/v1/Tollfree/Verifications?PageSize=50",
    row: (x) => ({ sid: x.sid, name: x.tollfree_phone_number_sid, detail: x.status }) },
  { section: "Studio flows", key: "flows", url: "https://studio.twilio.com/v2/Flows?PageSize=100",
    row: (x) => ({ sid: x.sid, name: x.friendly_name, detail: x.status }) },
  { section: "Functions services", key: "services", url: "https://serverless.twilio.com/v1/Services?PageSize=100",
    row: (x) => ({ sid: x.sid, name: x.friendly_name || x.unique_name, detail: null }) },
  { section: "Verify services", key: "services", url: "https://verify.twilio.com/v2/Services?PageSize=100",
    row: (x) => ({ sid: x.sid, name: x.friendly_name, detail: null }) },
];

const readSetup = async (sid, { key, scoped, url, row }) =>
  (await twilioList(scoped ? `${A(sid)}/${scoped}?PageSize=1000` : url, key)).map((x) => ({ accountSid: sid, ...row(x) }));

/** All-time usage for one account alone, one row per product it has used. */
async function fetchUsageTotals(sid) {
  const rows = await twilioList(
    `${A(sid)}/Usage/Records/AllTime.json?IncludeSubaccounts=false&PageSize=1000`,
    "usage_records",
  );
  return rows
    .map((r) => ({
      accountSid: sid,
      category: r.category,
      count: Number(r.count) || 0,
      usage: Number(r.usage) || 0,
      usageUnit: r.usage_unit,
      price: Number(r.price) || 0,
      priceUnit: r.price_unit,
    }))
    .filter((r) => r.count || r.usage || r.price);
}

/** Sections only the owning account can read, as [section, reader] pairs. */
const OWN_SECTIONS = [
  ["Messaging services", fetchMessagingServices],
  ["10DLC brands", fetchBrands],
  ["10DLC business details", fetchBusinessDetails],
  ["SIP trunks", fetchTrunks],
  ["Regulatory bundles", fetchBundles],
  ...OTHER_SETUP.filter((o) => !o.scoped).map((o) => [o.section, (sid) => readSetup(sid, o)]),
];

/**
 * The same inventory for every subaccount. Several are read at a time, since
 * there can be thousands. A failure is counted against its section, so one
 * unreadable subaccount never hides.
 */
async function fetchFromSubaccounts(subaccounts) {
  const readers = {
    "Phone numbers": fetchNumbers,
    "Short codes": fetchShortCodes,
    Usage: fetchUsageTotals,
    ...Object.fromEntries(OTHER_SETUP.filter((o) => o.scoped).map((o) => [o.section, (sid) => readSetup(sid, o)])),
    ...Object.fromEntries(OWN_SECTIONS.map(([section, read]) => [section, (sid) => asSubaccount(sid, () => read(sid))])),
  };
  const found = Object.fromEntries(Object.keys(readers).map((k) => [k, []]));
  const failures = Object.fromEntries(Object.keys(readers).map((k) => [k, []]));

  const ownSections = new Set(OWN_SECTIONS.map(([section]) => section));

  let next = 0;
  const worker = async () => {
    while (next < subaccounts.length) {
      const i = next++;
      if (i % 100 === 0) process.stderr.write(`  … subaccounts ${i + 1} of ${subaccounts.length}\n`);
      const { sid, status } = subaccounts[i];
      for (const [section, read] of Object.entries(readers)) {
        // A closed subaccount has released what it had, but its usage remains.
        if (status === "closed" && section !== "Usage") continue;
        // Twilio refuses any sign-in as a suspended subaccount; reported once below.
        if (status === "suspended" && ownSections.has(section)) continue;
        try {
          found[section].push(...(await read(sid)));
        } catch (err) {
          failures[section].push(err);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: 16 }, worker));

  for (const [section, errors] of Object.entries(failures)) {
    coverage.push({
      section: `${section} in subaccounts`,
      status: errors.length ? "couldn't read" : "read",
      detail: errors.length ? `failed for ${errors.length} of ${subaccounts.length}: ${reasonFor(errors[0])}` : null,
    });
  }
  const suspended = subaccounts.filter((s) => s.status === "suspended");
  if (suspended.length) {
    coverage.push({
      section: "Suspended subaccounts",
      status: "partly read",
      detail:
        `Twilio doesn't allow signing in to ${suspended.length} suspended subaccount(s), so only their numbers, ` +
        `usage and basic setup were read: ${suspended.map((s) => s.sid).join(" ")}`,
    });
  }
  return found;
}

/**
 * Twilio's rolled-up usage can include some that belongs to no subaccount it
 * lists. Report that difference on its own rows, so the parts always add up.
 */
function unattributedUsage(own, rolledUp, subaccountUsage) {
  const attributed = new Map();
  const add = (category, count, usage, price) => {
    const t = attributed.get(category) || { count: 0, usage: 0, price: 0 };
    attributed.set(category, { count: t.count + count, usage: t.usage + usage, price: t.price + price });
  };
  for (const [c, t] of Object.entries(own.totals)) add(c, t.totalCount, t.totalUsage, t.totalPrice);
  for (const u of subaccountUsage) add(u.category, u.count, u.usage, u.price);

  return Object.entries(rolledUp.totals)
    .map(([category, t]) => {
      const a = attributed.get(category) || { count: 0, usage: 0, price: 0 };
      return {
        accountSid: null,
        category,
        count: Math.max(0, t.totalCount - a.count),
        usage: Number(Math.max(0, t.totalUsage - a.usage).toFixed(2)),
        usageUnit: t.usageUnit,
        price: Number(Math.max(0, t.totalPrice - a.price).toFixed(2)),
        priceUnit: t.priceUnit,
      };
    })
    .filter((r) => r.count || r.price >= 0.05);
}

/**
 * Optional per-number traffic. The Usage API reports account totals only, so
 * the only way to attribute volume to a number is to walk the Messages and
 * Calls lists. That is slow and rate-limited on a busy account, which is why
 * it is opt-in and capped.
 */
async function fetchPerNumber(sid, since, maxScan, ownNumbers) {
  const counts = new Map();
  /** Get (or create) the tally row for a number, so callers can just increment. */
  const rowFor = (num) => {
    if (!num) return null;
    let row = counts.get(num);
    if (!row) {
      row = { messagesOut: 0, messagesIn: 0, callsOut: 0, callsIn: 0, callMinutes: 0 };
      counts.set(num, row);
    }
    return row;
  };

  let truncated = false;

  const messages = await twilioList(
    `${A(sid)}/Messages.json?DateSent%3E=${since}&PageSize=1000`,
    "messages",
    { limit: maxScan },
  );
  if (messages.length >= maxScan) truncated = true;
  for (const m of messages) {
    const outbound = String(m.direction || "").startsWith("outbound");
    const num = outbound ? m.from : m.to;
    const row = rowFor(num);
    if (!row) continue;
    if (outbound) row.messagesOut++;
    else row.messagesIn++;
  }

  const calls = await twilioList(`${A(sid)}/Calls.json?StartTime%3E=${since}&PageSize=1000`, "calls", {
    limit: maxScan,
  });
  if (calls.length >= maxScan) truncated = true;
  for (const c of calls) {
    const outbound = String(c.direction || "").startsWith("outbound");
    const num = outbound ? c.from : c.to;
    const row = rowFor(num);
    if (!row) continue;
    if (outbound) row.callsOut++;
    else row.callsIn++;
    row.callMinutes += Math.ceil((Number(c.duration) || 0) / 60);
  }

  // Forwarded and client calls carry other people's numbers. Only this account's
  // own numbers are listed; the rest are added up without naming them.
  const numbers = {};
  const otherNumbers = { messagesOut: 0, messagesIn: 0, callsOut: 0, callsIn: 0, callMinutes: 0 };
  for (const [num, row] of counts) {
    if (ownNumbers.has(num)) numbers[num] = row;
    else for (const k of Object.keys(otherNumbers)) otherNumbers[k] += row[k];
  }

  return {
    since,
    truncated,
    scannedMessages: messages.length,
    scannedCalls: calls.length,
    numbers,
    otherNumbers,
  };
}

// ── CSV ────────────────────────────────────────────────────────────────────

/**
 * One escape handles two problems at once.
 *
 * Excel treats a cell starting with `=`, `+`, `-` or `@` as a formula — which
 * mangles every E.164 number in this file, and, worse, turns a friendly name
 * someone chose in Twilio into executable content when the sheet is opened
 * (CSV injection). Prefixing those values with an apostrophe is Excel's own
 * "this is text" marker: it forces the cell to text, displays nothing, and
 * defuses the formula. Other readers show a literal apostrophe, which is the
 * right trade when the stated destination is a spreadsheet.
 */
function csvCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "yes" : "no";

  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** Products with usage beyond messages, calls and numbers, highest cost first. */
function otherProducts(usage) {
  return Object.entries(usage.totals)
    .filter(([c, t]) => !COVERED_CATEGORIES.test(c) && (t.totalCount || t.totalUsage || t.totalPrice))
    .sort((a, b) => b[1].totalPrice - a[1].totalPrice);
}

/**
 * Everything in one sheet.
 *
 * The inventory is several tables of different shapes, so they are stacked as
 * titled sections rather than forced into one set of columns — a union of every
 * column would leave most cells blank on most rows and read worse. Excel and
 * Sheets both open a stacked CSV fine; each section has its own header row and
 * a blank line before the next.
 */
function buildCsv(inv) {
  const sections = [];
  const section = (title, headers, rows) => {
    if (!rows.length) return;
    sections.push({ title, headers, rows });
  };

  section("ACCOUNT", ["field", "value"], [
    ["account_sid", inv.account.sid],
    ["friendly_name", inv.account.friendlyName],
    ["type", inv.account.type],
    ["status", inv.account.status],
    ["date_created", inv.account.dateCreated],
    ["usage_since", inv.since],
    ["subaccounts", wasRead("Subaccounts") ? inv.subaccounts.length : "couldn't read"],
    ["numbers", wasRead("Phone numbers") ? inv.numbers.length : "couldn't read"],
    ["short_codes", wasRead("Short codes") ? inv.shortCodes.length : "couldn't read"],
    ...(inv.perNumber?.truncated ? [["per_number_traffic", "partial: stopped at the --max-scan limit"]] : []),
    ["generated_at", inv.generatedAt],
  ]);

  const nameOf = new Map([[inv.account.sid, inv.account.friendlyName], ...inv.subaccounts.map((s) => [s.sid, s.friendlyName])]);

  section(
    "NUMBERS",
    [
      "account_sid", "account_name", "number", "country", "friendly_name", "voice", "sms", "mms", "fax",
      "voice_url", "voice_application_sid", "sms_url", "sms_application_sid", "status_callback", "messaging_service_sid",
      "trunk_sid", "bundle_sid", "has_address", "emergency_status", "date_created", "sid",
    ],
    inv.numbers.map((n) => [
      n.accountSid, nameOf.get(n.accountSid), n.number, n.country, n.friendlyName,
      n.capabilities.voice, n.capabilities.sms, n.capabilities.mms, n.capabilities.fax,
      n.voiceUrl, n.voiceApplicationSid, n.smsUrl, n.smsApplicationSid, n.statusCallback, n.messagingServiceSid,
      n.trunkSid, n.bundleSid, n.hasAddress, n.emergencyStatus, n.dateCreated, n.sid,
    ]),
  );

  section(
    "SHORT CODES",
    ["account_sid", "short_code", "friendly_name", "sms_url", "sid"],
    inv.shortCodes.map((c) => [c.accountSid, c.shortCode, c.friendlyName, c.smsUrl, c.sid]),
  );

  // Scope matters: `this-account` matches the numbers above, `with-subaccounts`
  // is the rolled-up figure the Twilio console shows.
  const scopes = [["this-account", inv.usage]];
  if (inv.usageWithSubaccounts) scopes.push(["with-subaccounts", inv.usageWithSubaccounts]);

  section(
    "USAGE TOTALS",
    ["scope", "category", "months_observed", "total_count", "total_usage", "usage_unit", "total_price", "price_unit", "avg_monthly_count", "avg_monthly_usage"],
    scopes.flatMap(([scope, u]) =>
      Object.entries(u.totals)
        .filter(([, t]) => t.totalCount || t.totalUsage || t.totalPrice)
        .map(([category, t]) => [
          scope, category, t.monthsObserved, t.totalCount, t.totalUsage, t.usageUnit,
          t.totalPrice, t.priceUnit, t.avgMonthlyCount, t.avgMonthlyUsage,
        ]),
    ),
  );

  section(
    "OTHER TWILIO PRODUCTS IN USE",
    ["scope", "product", "months_observed", "total_usage", "usage_unit", "total_price", "price_unit"],
    scopes.flatMap(([scope, u]) =>
      otherProducts(u).map(([c, t]) => [scope, c, t.monthsObserved, t.totalUsage, t.usageUnit, t.totalPrice, t.priceUnit]),
    ),
  );

  section(
    "USAGE BY SUBACCOUNT",
    ["account_sid", "account_name", "product", "total_count", "total_usage", "usage_unit", "total_price", "price_unit"],
    inv.subaccountUsage.map((u) => [
      u.accountSid, u.accountSid ? nameOf.get(u.accountSid) : "(no listed subaccount)", u.category, u.count, u.usage, u.usageUnit, u.price, u.priceUnit,
    ]),
  );

  const byMonth = [];
  for (const [scope, u] of scopes) {
    for (const [category, months] of Object.entries(u.monthly)) {
      for (const m of months) {
        byMonth.push([scope, m.month, category, m.count, m.usage, m.usageUnit, m.price, m.priceUnit]);
      }
    }
  }
  byMonth.sort(
    (a, b) =>
      String(a[0]).localeCompare(String(b[0])) ||
      String(a[1]).localeCompare(String(b[1])) ||
      String(a[2]).localeCompare(String(b[2])),
  );
  section("USAGE BY MONTH", ["scope", "month", "category", "count", "usage", "usage_unit", "price", "price_unit"], byMonth);

  section(
    "MESSAGING SERVICES",
    ["account_sid", "account_name", "sid", "friendly_name", "inbound_request_url", "status_callback", "use_inbound_webhook_on_number", "campaign_sid", "campaign_status", "campaign_use_case", "campaign_description", "brand_sid"],
    inv.messagingServices.flatMap((s) => {
      const base = [s.accountSid, nameOf.get(s.accountSid), s.sid, s.friendlyName, s.inboundRequestUrl, s.statusCallback, s.useInboundWebhookOnNumber];
      if (!s.campaigns.length) return [[...base, "", s.campaignsRead ? "" : "couldn't read", "", "", ""]];
      return s.campaigns.map((c) => [...base, c.sid, c.status, c.useCase, c.description, c.brandRegistrationSid]);
    }),
  );

  section(
    "10DLC BRANDS",
    ["account_sid", "account_name", "sid", "status", "brand_type", "identity_status", "failure_reason", "brand_score", "tax_exempt_status", "government_entity", "russell_3000", "tcr_id", "customer_profile_sid", "a2p_profile_sid"],
    inv.brands.map((b) => [
      b.accountSid, nameOf.get(b.accountSid), b.sid, b.status, b.brandType, b.identityStatus, b.failureReason, b.brandScore,
      b.taxExemptStatus, b.governmentEntity, b.russell3000, b.tcrId, b.customerProfileSid, b.a2pProfileSid,
    ]),
  );

  const brandsOf = (profileSid) =>
    inv.brands.filter((b) => b.customerProfileSid === profileSid || b.a2pProfileSid === profileSid).map((b) => b.sid).join(" ");
  section(
    "10DLC BUSINESS DETAILS",
    ["account_sid", "account_name", "brand_sid", "profile_name", "profile_status", "item", "field", "value", "profile_sid", "item_sid"],
    inv.businessDetails.map((d) => [
      d.accountSid, nameOf.get(d.accountSid), brandsOf(d.profileSid), d.profileName, d.profileStatus, d.item, d.field, d.value, d.profileSid, d.itemSid,
    ]),
  );

  const campaigns = inv.messagingServices.flatMap((s) => s.campaigns.map((c) => ({ accountSid: s.accountSid, serviceSid: s.sid, ...c })));
  const samples = Math.max(0, ...campaigns.map((c) => c.messageSamples.length));
  section(
    "10DLC CAMPAIGNS",
    [
      "account_sid", "account_name", "sid", "messaging_service_sid", "brand_sid", "status", "use_case", "description", "message_flow",
      ...Array.from({ length: samples }, (_, i) => `message_sample_${i + 1}`),
      "opt_in_keywords", "opt_in_message", "opt_out_keywords", "opt_out_message", "help_keywords", "help_message",
      "has_embedded_links", "has_embedded_phone", "subscriber_opt_in", "age_gated", "direct_lending", "campaign_id", "errors",
    ],
    campaigns.map((c) => [
      c.accountSid, nameOf.get(c.accountSid), c.sid, c.serviceSid, c.brandRegistrationSid, c.status, c.useCase, c.description, c.messageFlow,
      ...Array.from({ length: samples }, (_, i) => c.messageSamples[i]),
      c.optInKeywords.join(" "), c.optInMessage, c.optOutKeywords.join(" "), c.optOutMessage, c.helpKeywords.join(" "), c.helpMessage,
      c.hasEmbeddedLinks, c.hasEmbeddedPhone, c.subscriberOptIn, c.ageGated, c.directLending, c.campaignId, c.errors,
    ]),
  );

  section(
    "SIP TRUNKS",
    ["account_sid", "account_name", "sid", "friendly_name", "domain_name", "numbers", "origination_urls", "secure", "recording", "transfer_mode", "credential_lists", "ip_access_control_lists", "disaster_recovery_url"],
    inv.sipTrunks.map((t) => [
      t.accountSid, nameOf.get(t.accountSid), t.sid, t.friendlyName, t.domainName, t.numbers, t.originationUrls.join(" "), t.secure, t.recording,
      t.transferMode, t.credentialLists, t.ipAccessControlLists, t.disasterRecoveryUrl,
    ]),
  );

  section(
    "REGULATORY BUNDLES",
    ["account_sid", "account_name", "sid", "name", "status", "country", "number_type", "valid_until"],
    inv.regulatoryBundles.map((b) => [b.accountSid, nameOf.get(b.accountSid), b.sid, b.name, b.status, b.country, b.numberType, b.validUntil]),
  );

  section(
    "OTHER SETUP",
    ["account_sid", "account_name", "type", "name", "detail", "sid"],
    Object.entries(inv.otherSetup).flatMap(([type, rows]) => rows.map((x) => [x.accountSid, nameOf.get(x.accountSid), type, x.name, x.detail, x.sid])),
  );

  if (inv.perNumber) {
    section(
      "PER-NUMBER TRAFFIC",
      ["number", "messages_out", "messages_in", "calls_out", "calls_in", "call_minutes"],
      [...Object.entries(inv.perNumber.numbers), ["other numbers", inv.perNumber.otherNumbers]].map(([num, r]) => [
        num, r.messagesOut, r.messagesIn, r.callsOut, r.callsIn, r.callMinutes,
      ]),
    );
  }

  section(
    "SUBACCOUNTS",
    ["sid", "friendly_name", "status"],
    inv.subaccounts.map((s) => [s.sid, s.friendlyName, s.status]),
  );

  section("WHAT WAS READ", ["section", "status", "detail"], inv.coverage.map((c) => [c.section, c.status, c.detail]));

  const lines = [];
  for (const { title, headers, rows } of sections) {
    if (lines.length) lines.push("");
    // Bracketed, not "== TITLE ==": a leading = would trip the formula escape
    // above and land an apostrophe in the file.
    lines.push(csvCell(`[${title}]`));
    lines.push(headers.map(csvCell).join(","));
    for (const row of rows) lines.push(row.map(csvCell).join(","));
  }
  // BOM so Excel reads it as UTF-8, CRLF because Excel is happiest with it.
  return "\ufeff" + lines.join("\r\n") + "\r\n";
}

// ── Report ─────────────────────────────────────────────────────────────────

function printSummary(inv) {
  const { account, numbers, usage } = inv;
  const line = (s = "") => console.log(s);

  line();
  line("─".repeat(72));
  line("  Twilio → Dial migration inventory");
  line("─".repeat(72));
  line(`  Account       ${account.friendlyName ? `${account.friendlyName} (${account.sid})` : account.sid}`);
  if (account.type) line(`  Type          ${account.type}${account.status !== "active" ? ` · ${account.status}` : ""}`);
  if (inv.subaccounts.length) line(`  Subaccounts   ${inv.subaccounts.length} (included below)`);
  else if (!wasRead("Subaccounts") && !inv.isSubaccountRun) line("  Subaccounts   couldn't read");
  line();

  const cap = (k) => numbers.filter((n) => n.capabilities[k]).length;
  if (!wasRead("Phone numbers")) line("  Numbers       couldn't read");
  else line(`  Numbers       ${numbers.length}  ·  voice ${cap("voice")} · sms ${cap("sms")} · mms ${cap("mms")}`);
  const domestic = numbers.filter((n) => n.country === "US/CA").length;
  if (numbers.length) line(`  US/CA         ${domestic}  ·  other countries ${numbers.length - domestic}`);
  const inSubs = numbers.filter((n) => n.accountSid !== account.sid).length;
  if (inSubs) line(`  Of these      ${inSubs} in subaccounts`);
  if (inv.shortCodes.length) line(`  Short codes   ${inv.shortCodes.length}`);
  line();

  if (!wasRead("Usage")) line("  Usage         couldn't read");
  const observed = Math.max(0, ...TRAFFIC_CATEGORIES.map((c) => usage.totals[c]?.monthsObserved || 0));
  line(
    `  Usage — this account only, full history since ${usage.since}` +
      `  (${observed} month${observed === 1 ? "" : "s"} with activity)`,
  );
  for (const c of TRAFFIC_CATEGORIES) {
    const t = usage.totals[c];
    if (!t || (!t.totalCount && !t.totalUsage)) continue;
    const unit = t.usageUnit ? ` ${t.usageUnit}` : "";
    line(
      `    ${c.padEnd(16)} ${String(t.totalCount).padStart(9)} total  ·  ${String(t.avgMonthlyCount).padStart(
        8,
      )}/mo  ·  ${t.totalUsage}${unit}`,
    );
  }
  line();

  // Only worth showing when subaccounts actually carry traffic of their own.
  const roll = inv.usageWithSubaccounts;
  if (roll) {
    const differs = TRAFFIC_CATEGORIES.some(
      (c) => (roll.totals[c]?.totalCount || 0) !== (usage.totals[c]?.totalCount || 0),
    );
    if (differs) {
      line(`  Including all ${inv.subaccounts.length} subaccounts`);
      for (const c of TRAFFIC_CATEGORIES) {
        const t = roll.totals[c];
        const own = usage.totals[c]?.totalCount || 0;
        if (!t || (!t.totalCount && !t.totalUsage)) continue;
        const unit = t.usageUnit ? ` ${t.usageUnit}` : "";
        line(
          `    ${c.padEnd(16)} ${String(t.totalCount).padStart(9)} total  ·  ` +
            `${String(t.totalCount - own).padStart(8)} from subaccounts  ·  ${t.totalUsage}${unit}`,
        );
      }
    } else {
      line("  Subaccounts carry no traffic of their own.");
    }
    line();
  }

  const others = otherProducts(roll || usage);
  if (others.length) {
    line("  Other Twilio products in use");
    for (const [c, t] of others.slice(0, 15)) {
      line(`    ${c.padEnd(40)} ${t.totalPrice.toFixed(2).padStart(12)} ${(t.priceUnit || "").toUpperCase()}`);
    }
    if (others.length > 15) line(`    … and ${others.length - 15} more in the output file`);
    line();
  }

  const setup = [
    ["Messaging Services", inv.messagingServices],
    ["10DLC brands", inv.brands],
    ["10DLC campaigns", inv.messagingServices.flatMap((s) => s.campaigns)],
    ["10DLC business profiles", [...new Set(inv.businessDetails.map((d) => d.profileSid))]],
    ["SIP trunks", inv.sipTrunks],
    ["Regulatory bundles", inv.regulatoryBundles],
    ...Object.entries(inv.otherSetup),
  ].filter(([, rows]) => rows.length);
  if (setup.length) {
    line("  Also set up on this account");
    for (const [name, rows] of setup) line(`    ${name.padEnd(26)} ${rows.length}`);
    line();
  }

  const gaps = inv.coverage.filter((c) => c.status !== "read");
  if (gaps.length) {
    line("  Not read (everything else was collected)");
    for (const g of gaps) line(`    ${g.section}: ${g.detail}`);
    line();
  }

  line("─".repeat(72));
  line();
}

// ── Main ───────────────────────────────────────────────────────────────────

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { accountSid, auth } = await credentials();
  AUTH_HEADER = auth;

  // Subaccount resources are read with the *parent's* credentials and the
  // subaccount in the URL — a subaccount SID in the auth header is a 401. So the
  // account being read is tracked separately from the one doing the reading.
  const targetSid = opts.account || accountSid;
  const crossAccount = targetSid !== accountSid;
  if (opts.account && !/^AC[0-9a-f]{32}$/i.test(opts.account)) {
    console.error(`--account should look like AC… — got "${opts.account}"`);
    process.exit(1);
  }

  // A Standard API key can read this account but not the account record or the
  // subaccount list, so carry on without them. If the numbers can't be read
  // either, the credentials themselves are wrong, and that does stop the run.
  let accountError = null;
  const account = await collect(
    "Account details",
    () => fetchAccount(targetSid).catch((err) => { accountError = err; throw err; }),
    { sid: targetSid },
  );

  // Everything time-bounded below starts the day the account was created, so a
  // migration sees the full history rather than a window someone had to pick.
  const since = toStartDate(account.dateCreated);

  const numbers = await collect("Phone numbers", () => fetchNumbers(targetSid));
  if (accountError && !wasRead("Phone numbers")) throw accountError;

  // `Accounts` is scoped by the credentials, not the URL, so asking for it
  // while targeting a subaccount returns the *parent's* whole list. Twilio
  // subaccounts cannot themselves have subaccounts, so the answer is none.
  const subaccounts = crossAccount ? [] : await collect("Subaccounts", () => fetchSubaccounts(targetSid));

  const shortCodes = await collect("Short codes", () => fetchShortCodes(targetSid));

  // Parent-only, so the traffic matches the numbers listed above it.
  const noUsage = { since, includesSubaccounts: false, monthly: {}, totals: {} };
  const usage = await collect("Usage", () => fetchUsage(targetSid, since, false), noUsage);

  // The rollup is the account's true footprint, and is what the Twilio console
  // shows. Only worth a second pass when there are subaccounts to roll up.
  let usageWithSubaccounts = null;
  if (subaccounts.length) {
    usageWithSubaccounts = await collect("Usage including subaccounts", () => fetchUsage(targetSid, since, true), null);
  }

  // These belong to whoever is signed in, not to the account in the URL, so a
  // --account run signs in as that subaccount to read them.
  const own = {};
  for (const [section, read] of OWN_SECTIONS) {
    own[section] = await collect(section, async () =>
      crossAccount ? asSubaccount(targetSid, () => read(targetSid)) : read(targetSid),
    );
  }
  const messagingServices = own["Messaging services"];
  const brands = own["10DLC brands"];
  const businessDetails = own["10DLC business details"];
  const sipTrunks = own["SIP trunks"];
  const regulatoryBundles = own["Regulatory bundles"];

  const otherSetup = {};
  for (const o of OTHER_SETUP) {
    const read = () => readSetup(targetSid, o);
    otherSetup[o.section] = o.scoped ? await collect(o.section, read) : own[o.section];
  }

  // Counted before the subaccounts' numbers join the list: --per-number only
  // walks this account's own traffic.
  const ownNumbers = new Set(numbers.map((n) => n.number));

  let subaccountUsage = [];
  if (subaccounts.length) {
    const found = await fetchFromSubaccounts(subaccounts);
    numbers.push(...found["Phone numbers"]);
    shortCodes.push(...found["Short codes"]);
    messagingServices.push(...found["Messaging services"]);
    brands.push(...found["10DLC brands"]);
    businessDetails.push(...found["10DLC business details"]);
    sipTrunks.push(...found["SIP trunks"]);
    regulatoryBundles.push(...found["Regulatory bundles"]);
    subaccountUsage = found.Usage;
    if (wasRead("Usage") && usageWithSubaccounts) {
      subaccountUsage.push(...unattributedUsage(usage, usageWithSubaccounts, subaccountUsage));
    }
    for (const section of Object.keys(otherSetup)) otherSetup[section].push(...(found[section] || []));
  }

  const unread = messagingServices.filter((s) => !s.campaignsRead).length;
  coverage.push({
    section: "10DLC campaigns",
    status: unread ? "couldn't read" : "read",
    detail: unread ? `failed for ${unread} of ${messagingServices.length} Messaging Services` : null,
  });

  const unreadItems = businessDetails.filter((d) => d.unread).length;
  if (unreadItems) {
    coverage.push({ section: "10DLC business details, some items", status: "couldn't read", detail: `${unreadItems} item(s), marked in that section` });
  }

  let perNumber = null;
  if (opts.perNumber) {
    perNumber = await collect("Per-number traffic", () => fetchPerNumber(targetSid, since, opts.maxScan, ownNumbers), null);
  }

  const inventory = {
    generatedAt: new Date().toISOString(),
    since,
    account,
    isSubaccountRun: crossAccount,
    coverage,
    subaccounts,
    numbers,
    shortCodes,
    usage,
    usageWithSubaccounts,
    subaccountUsage,
    messagingServices,
    brands,
    businessDetails,
    sipTrunks,
    regulatoryBundles,
    otherSetup,
    perNumber,
  };

  writeFileSync(opts.out, buildCsv(inventory));

  printSummary(inventory);
  console.log(`  Written to ${opts.out}`);
}

main().catch((err) => {
  console.error(`\n  Failed: ${err.message}\n`);
  process.exit(1);
});
