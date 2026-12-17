# Twilio → Dial migration inventory

> **Just need to run it?** See [QUICKSTART.md](./QUICKSTART.md) — four steps, about a minute.

Takes stock of a Twilio account before a migration: every number and what it can do, how
it's wired today, how much each Twilio product on the account is used, and the registrations
behind that traffic.

It **reports, it doesn't advise** — everything in the output is a fact read from Twilio.
No recommendations, no pricing, no judgement about what should move.

The output contains your real phone numbers and account identifiers; treat it as you would
any export from your Twilio console.

Output is one file, `twilio-inventory.csv`, plus a summary printed to your terminal.

## What it reads

| Area | Twilio resource |
|---|---|
| Account identity | `Accounts/{sid}` — SID, friendly name, trial vs full |
| Subaccounts | `Accounts` — and everything in this table for each one (see below) |
| Phone numbers | `IncomingPhoneNumbers` — capabilities, TwiML URLs, webhooks, trunk, Messaging Service |
| Short codes | `SMS/ShortCodes` |
| Usage | `Usage/Records/Monthly` — every Twilio product with usage, with volume and cost by month, from day one, in both scopes (see below) |
| Messaging Services | `Services` and their inbound webhooks |
| 10DLC | `a2p/BrandRegistrations`; the business details behind each brand, from Trust Hub (`CustomerProfiles`, `TrustProducts`, `EndUsers`, `SupportingDocuments`); and each service's `Compliance/Usa2p` campaign with its sample messages, opt-in flow and replies |
| SIP | `Trunks` (origination URLs, and how many numbers, credential lists and IP lists each has) and `SIP/Domains` |
| Regulatory | `RegulatoryCompliance/Bundles` — name, status, country, number type — and the country of each `Address` |
| Other setup | TwiML apps, verified caller IDs, WhatsApp senders, toll-free verifications, Studio flows, Functions services, Verify services — names and status only |

Usage is read without a product filter, so a product that isn't in this table still shows up
under **Other Twilio products in use**, with its usage and cost. Something that is set up but
has never been used, and isn't in the table, won't appear; mention it when you send the file.

## Safety

You're handing a script your production telecom credentials, so these things are deliberate:

- **Zero dependencies.** Node 18+ and nothing else. `inventory.mjs` is one file you can read
  end to end before running it.
- **Read-only.** Every request is a `GET`. Nothing in the file creates, updates, or deletes
  anything in your Twilio account.
- **Twilio only.** Requests go to `twilio.com` and nowhere else. The script runs on your
  computer, and your credentials are never sent to Dial.
- **No message content, no secrets.** Messages, recordings and your credentials are never
  written to the output. Usernames, passwords and query values in webhook URLs are replaced
  with `***`. A secret that is part of a URL's path can't be recognized, so look over the
  URLs before sending the file.

**The file does contain your 10DLC business details**: legal name, tax ID, address, website and
the names, emails and phone numbers of the contact people, as submitted to Twilio. They're
needed to register your business again. Send the file privately.

### Which credentials

Use your account's **auth token**. It's the only Twilio credential that can read everything,
subaccounts included. It isn't read-only by itself, since Twilio has no read-only credential that covers
all of this; what keeps the run read-only is the script, where one function (`twilioGet`)
makes every request. The script asks for the token when it starts and doesn't save it.

If you have **no subaccounts**, a **Standard** [API key](https://www.twilio.com/docs/iam/api-keys)
works too, and you can delete it afterwards. Twilio doesn't let API keys read subaccounts, so with
one the account details and subaccount list show up as "couldn't read".

## Setup

```bash
cd migrate-to-dial/from-twilio/node
node inventory.mjs      # asks for your Account SID and auth token
```

To skip the questions, or to use an API key, copy `.env.example` to `.env` and fill it in. Delete
`.env` when you're done.

## Options

```bash
node inventory.mjs --per-number      # attribute traffic to individual numbers (slow)
node inventory.mjs --account AC123…  # one subaccount only (see below)
node inventory.mjs --out acct2.csv   # output path
```

There's no time-window flag: usage always covers the account's **full history**, starting
from the month it was created. A migration wants the whole picture, and Twilio dates the
account for us, so there's nothing to pick.

**`--per-number`** walks the Messages and Calls lists to attribute volume to individual numbers.
Twilio's Usage API reports account totals only, so this is the only way to get a per-number
breakdown — and on a busy account it's slow and rate-limited. Since the window is the account's
whole life, it's capped at 50,000 records per resource (`--max-scan`); the
`[ACCOUNT]` section says so when it hits the cap, and the account-level totals stay exact either way.
Only this account's own numbers are listed; traffic on any other number is added up as
"other numbers".

## The CSV

`twilio-inventory.csv` holds everything in one sheet, as titled sections stacked one after
another — `[ACCOUNT]`, `[NUMBERS]`, `[SHORT CODES]`, `[USAGE TOTALS]`, `[USAGE BY MONTH]`, `[USAGE BY SUBACCOUNT]`,
`[OTHER TWILIO PRODUCTS IN USE]`, `[MESSAGING SERVICES]`, `[10DLC BRANDS]`,
`[10DLC BUSINESS DETAILS]`, `[10DLC CAMPAIGNS]`, `[SIP TRUNKS]`,
`[REGULATORY BUNDLES]`, `[OTHER SETUP]`, `[SUBACCOUNTS]`, `[WHAT WAS READ]`, and
`[PER-NUMBER TRAFFIC]` with `--per-number`. Sections with nothing in them are left out.

They're stacked rather than merged into one set of columns because the tables have different
shapes: a union of every column would leave most cells blank on most rows and read worse.
Excel and Sheets both open it fine — each section has its own header row and a blank line
before the next.

Two details that matter when this lands in Excel:

- **Numbers stay text.** Excel reads a cell starting with `+`, `=`, `-` or `@` as a formula,
  which mangles E.164 numbers. Those values are written with a leading apostrophe — Excel's
  own "treat this as text" marker, invisible in the cell. The same escape defuses
  [CSV injection](https://owasp.org/www-community/attacks/CSV_Injection), so a friendly name
  someone typed into Twilio can't execute when you open the sheet.
- **UTF-8 is declared.** The file carries a byte-order mark, so accented names survive the
  trip into Excel instead of arriving as mojibake.

## Subaccounts

Twilio is inconsistent here, and it's the easiest number on the whole report to misread.

`IncomingPhoneNumbers`, `Calls` and `Messages` return **only the account you queried**. The
Usage API is the opposite: it defaults to `IncludeSubaccounts=true`, so a parent account's
usage silently includes every subaccount's traffic. Left alone, that reports numbers for one
account and traffic for hundreds.

So usage is collected **twice**, with the scope always sent explicitly:

| Scope | Meaning |
|---|---|
| `this-account` | Only the account you queried — matches the numbers in the same report |
| `with-subaccounts` | The parent plus every subaccount, which is what the Twilio console shows |

The terminal prints the first and, when subaccounts carry traffic of their own, the second
with the difference broken out. Every usage row in the CSV carries a `scope` column, so the
two can't be added together by accident.

One run on the parent account covers every subaccount too, with the same sections: numbers, usage,
10DLC, Messaging Services, SIP trunks and the rest. Every row carries the `account_sid` it belongs
to. For closed subaccounts only usage is read, since they no longer hold anything, and Twilio limits what can be read from suspended ones. Usage that Twilio
counts in the total but doesn't attribute to a subaccount it lists is shown as
`(no listed subaccount)`. With thousands of subaccounts a run can take half an hour or more.

Twilio only shows some of this (10DLC, Messaging Services, SIP trunks, regulatory bundles, WhatsApp,
toll-free, Studio, Functions, Verify) to the account that owns it. To read it, the script uses each
subaccount's own auth token, which Twilio includes when the parent account reads its account list.
The tokens stay in memory, are only used for the same `GET` requests, and are never printed or
written to the file.

To look at a single subaccount, run the script with `--account <SID>` and keep using the parent account's credentials.

## Reading the output

The CSV holds everything. The terminal summary is just the headline counts — numbers by capability, and total and
average monthly volume per category over the account's full history.

Twilio's usage categories overlap: `calls` includes `calls-inbound`, for example. Don't add the
rows together; `totalprice` is Twilio's own total.

**What was read** lists every section and whether it could be read. "Couldn't read" means
Twilio refused or failed that one request, usually because of the credentials' permissions. The
rest of the inventory is unaffected, and an empty section that was read really is empty.

## Next

Send `twilio-inventory.csv` to your Dial contact, who'll work through
what it means for your migration: what moves cleanly, what changes shape, and what Dial
doesn't do.
