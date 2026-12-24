# Twilio inventory — quickstart

A read-only script that reads your Twilio account and writes one spreadsheet describing what's
on it. It only ever reads: every request is a `GET`, and it has no dependencies to install.

Takes about a minute, or longer if you have many subaccounts.

## 1. Find your Twilio credentials

On the [Twilio Console](https://console.twilio.com) dashboard, under **Account Info**:

- **Account SID**, which starts with `AC`
- **Auth Token**

The auth token can do anything in your account, so don't send it to anyone, including us. The script runs on
your computer, uses the token only to read from Twilio, and doesn't save it.

If you have more than one separate Twilio account, run the script once for each, and use `--out` to give
each run its own file name. Subaccounts are included automatically.

## 2. Download the script

```bash
git clone https://github.com/GetDial-AI/playbooks
cd playbooks/migrate-to-dial/from-twilio/node
```

## 3. Run it

Requires [Node](https://nodejs.org) 18 or newer. There's nothing to install.

```bash
node inventory.mjs
```

It asks for the Account SID and the auth token. The token stays hidden when you paste it.

You'll get a summary in the terminal and one file in the same folder, `twilio-inventory.csv`, which
opens in Excel or Google Sheets.

If the summary lists something under "Not read", that's fine: send the file anyway.

## 4. Send it back

Send the file privately to your Dial contact. It contains your phone numbers and account identifiers and, if
you registered for 10DLC, your business details as submitted to Twilio: legal name, tax ID, address and
contact people. We need those to register your business on Dial. It doesn't contain
messages, recordings or your credentials.

---

Something not working, or the account is too large to finish? Tell your Dial contact what you
saw — don't spend time on it.

For everything the script collects and the options it takes, see [README.md](./README.md).
