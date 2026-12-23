# Checks

You run these with the Dial tools. A check passes only when you saw the result yourself. Don't mark something done because the owner said so or because no error came back.

Tell the owner the outcome in one line: "Account and number: working." or "Not yet: the number is still being set up. I'll look again in a minute."

## Check 1: account and number

`get_account_status` and `list_numbers`:

| Look at | Should be | If not |
|---|---|---|
| account `ready` | true | follow `nextStep` |
| `setupStatus` | `ready` | still being set up. Go on with step 2 and look again later |
| `capabilities` | includes `call`, plus the text channels they want | see `channels.md` |
| `callingEnabled` | true | switch it on |
| `forwardTo` | empty | calls ring a phone instead. Ask before clearing it |
| `whatsapp.status`, if they want WhatsApp | `ready` | no `whatsapp` at all: they press Add WhatsApp in the number's menu in the dashboard. Another status: it's still registering, look again later. An `error`: tell them what it says |
| `tenDlc`, on a Virtual number | approved, before texting US numbers | calls only for now |

You can't see the balance with these tools. Ask the owner to look at https://getdial.ai/dashboard/billing and make sure it isn't at zero, because calls and texts stop there.

## Check 2: name and voice

- The owner heard the greeting with the business name and the chosen name, and said yes to it.
- The voice is `female` or `male`, picked by them.

## Check 3: calls are live

Read the number again with `list_numbers`:
- `inboundInstruction` is the text you wrote, complete to the last line, and not Dial's default ("You are a friendly AI receptionist...").
- It has the right business name and receptionist's name, no braces, and nothing about another business.
- `inboundVoiceGender` and `nickname` are set.
- `profileResults` said `updated` for each text channel you named.
- Every fact in it is in the owner's material or was said by them.

## Check 4: the listener

For a webhook listener (Claude, Grok Bot, a server), `list_webhooks`:

| Look at | Should be | If not |
|---|---|---|
| a webhook with this number's id in `phoneNumberIds` | exactly one | none: it wasn't saved. Two: remove one with the owner's OK |
| `eventTypes` | includes `message.received` | edit it |
| `headers.Authorization` | starts with `Bear` | the word `Bearer` and a space are missing before the key. The most common mistake |
| `headers.anthropic-version`, for Claude | there | add it, with `2026-10-21` |
| a webhook with empty `phoneNumberIds` | none that replies to people | it gets this number's texts too, so customers could get two answers |

To fix a header, send the owner the edit link from the `list_webhooks` hint with `&header=<name>` added for each header. All header values have to be entered again there. You may fill in everything except the key.

Then `ping_webhook`, wait about half a minute and look at `lastPingSucceededAt`. A fresh time means the assistant accepted the request. The ping starts a real run, so it also answers texts that are already waiting: tell the owner before you send it.

For ChatGPT or dots, ask it to confirm the subscription for this number. For the local listener, `dial listen status` and `dial local-target list`.

## Check 5: live tests

Ask for one test at a time, then look it up.

| Test | The owner does | You look at | Passes when |
|---|---|---|---|
| Call | calls the number, asks something from the website, then something nobody told the receptionist | `list_calls` for the number, then `get_call` | right greeting, name and facts, admits what it doesn't know, takes a full message |
| Text | texts a question, on each text channel that is live | `list_messages` for the number | one reply with the right facts, within two minutes. Ask the owner if it showed up in the same chat they wrote from: Dial can list a reply's channel as `unknown` |
| Needs a person | texts a question that isn't in the facts | `list_messages`, and ask if the owner's mobile got a text | the customer hears "let me check", and the owner is told |
| Stop | texts "stop", then "start" with a question | `list_messages` | one goodbye, silence, then an answer after "start" |

If a text gets no answer: did it arrive, did the ping pass, and did a run start and stop halfway in the assistant's own history? A run waiting for permission to send is fixed by the owner allowing it there.

If the owner wants to stop testing, that's fine. Those rows say "not tested" in the report.

## The report

Show this at the end of step 5, and whenever they ask if everything is running. Three states only: Working (you saw it work), Not working (with the fix), Not tested. Leave out channels they didn't choose.

> **{Name}, front desk at {Business}**
> Number: {number}
>
> | | Status |
> |---|---|
> | Dial account and number | Working |
> | Calls | Working: tested {time} |
> | SMS | Not tested |
> | iMessage | Working: replied in {seconds} seconds |
> | WhatsApp | Not working yet: still registering |
> | Listener | Working |
> | Texts you when a person is needed | Working |
>
> Next: {the one thing left to do, or "Nothing. You're open."}
