# The listener: how texts reach you

Dial's voice agent answers calls by itself. Texts need a listener: something that wakes an AI agent when a text arrives, so it can answer. Without one, texts sit unread. Setting it up is part of the job, not an extra.

SMS, iMessage and WhatsApp all arrive as one event, `message.received`. One listener covers all three.

## Pick one

| The owner uses | Listener | Works |
|---|---|---|
| ChatGPT or dots | Built in, just ask | in the cloud |
| Claude (Pro, Max, Team, Enterprise), including Claude Duet users | A cloud scheduled task with an API trigger | in the cloud |
| Grok Bot | A routine with a webhook | in the cloud |
| Claude Code, OpenClaw, Codex or Hermes on a computer | Dial's local listener | while the computer is on |
| Their own server | A Dial webhook | in the cloud |

Rules for all of them:
- **One listener per number.** Check `list_webhooks` first. A webhook with no `phoneNumberIds` gets texts for every number, including hers. If it replies to people, customers get two answers. Tell the owner and offer to limit it to the other numbers.
- **Her number and `message.received` only.** Add `call.transcribed` if she texts callers after a call.
- **Never check on a schedule instead.** It burns credits even when nobody writes.
- **Keys go on Dial's page, never in chat.** Use the prefilled form link below, where the owner pastes the key.
- **Test it** with a real text before calling it done.

The prefilled form (URL-encode the values, repeat `header=` for each header):
`https://getdial.ai/dashboard/webhooks?new=1&event=message.received&number=<number id>&url=<listener URL>&header=Authorization`

## ChatGPT and dots

The owner says: "When a text comes in on my Dial number {number}, answer it using these rules", followed by the finished texting rules.

## Claude

A normal Claude chat can't be woken. Claude Duet can't be woken by a text either: it checks in every few hours, which is too slow for a front desk. What works is a cloud scheduled task (also called a routine) with an API trigger. Dial's webhook starts it directly, with nothing in between. Duet users have it too, on the same Claude account.

You can't create the API trigger yourself. Prepare the prompt and links, and walk the owner through it, one step at a time:

1. Make sure Dial is connected at claude.ai under connectors, not only on their computer.
2. Open https://claude.ai/code/routines and create a new cloud task called "{Name}, front desk texts". If it asks for a repository, any small private one works. She doesn't use it, and an empty one is best.
3. Paste the prompt below, filled in.
4. Trigger: choose **API**. Copy the URL and the token. The token is shown once.
5. In the task's advanced settings, under Connectors, keep only Dial. Strangers write these texts, so the task shouldn't reach the owner's email or files.
6. Open the prefilled Dial form with both headers: add `&header=Authorization&header=anthropic-version` to the link. Values: the word `Bearer`, a space and then the token in one box, and `2026-10-21` in the other. Click Add webhook, then run check 4 in `checks.md`. Pasting the token without the word `Bearer` is the most common mistake.
7. Test with a real text, then open the run from the task's History and look at it. If it stopped to ask for permission to send, the owner allows it there.

Prompt:

```text
A text just arrived on our Dial number {number} (number id {number id}). You are answering it as our front desk receptionist. This task exists to reply to people who text this number, and I want the replies sent without asking me each time.

The trigger doesn't include the message, so find it:
1. list_messages with numberId {number id}, direction inbound, since 24 hours ago.
2. For each sender, read the thread with list_messages: contact = the sender, numberId = {number id}.
3. Answer every thread whose newest message is from them. If several messages are waiting in a thread, answer them together. If there is nothing to answer, end.
4. Right before sending, read that thread once more. If a reply is already there, skip it: two runs can start close together.
5. start_typing, then send_message from {number}, with channel set to the one they used.
6. If a person is needed, text {the owner's name} at {the owner's mobile} from this number, once per case: who it is, their number, what they want and what you suggest.

Use only the Dial tools. Don't touch the repository.

{The finished texting rules}
```

What to tell the owner: each text starts a run and uses their Claude plan. A task takes up to 30 starts an hour, so a very busy line needs a server. The feature is in research preview. When a person is needed, the task texts the owner's mobile, so get that number and their OK first. Without it, nobody would see the request: a note inside the task's history isn't enough.

Claude Duet can still help: at its check-ins it can sum up the day's calls and texts from the Dial connector.

## Grok Bot

1. Create a routine called "{Name}, front desk texts" that starts from a webhook, with the finished texting rules and steps 2 to 6 of the Claude prompt in it.
2. Give the owner two links: the routine's Authorization header, and the prefilled Dial form with the routine's webhook URL.
3. They copy the header row, which must start with `Bearer`, paste it into the form, and click Add webhook.
4. Remove any routine that checks for texts on a schedule.

## Agents on a computer

Ask before installing the background listener.

```bash
dial listen install
dial local-target add cmd /path/to/handler
dial listen status
```

The handler is a small script that gets the event as JSON in its last argument, starts the agent in the background and exits right away, because the listener gives it 5 seconds. Write it for the owner's agent from Dial's page: https://docs.getdial.ai/integrations/methods/cli-command-target.md

- Continue only when `type` is `message.received`, `data.to` is her number and `data.source` is `external`. The listener passes on events from every number.
- Start the agent with the Dial tools only: no shell, no files, no email. Strangers write these texts.
- Don't put the message text in the command. Pass nothing, and let the agent read the thread itself, as in the Claude prompt.
- The computer has to be on. If it sleeps, texts wait, and after two minutes offline the event is lost. For a real business line, use a machine that stays on or one of the cloud options.

## Their own server

`create_webhook` with `eventTypes: ["message.received"]` and her `phoneNumberIds`. Verify `X-Dial-Signature`, answer within 10 seconds, and skip an `X-Dial-Event-ID` you've already seen.

## None of these

She can go live on calls today. Say plainly that texts to the number won't be answered yet, and don't advertise it for texts.

## After it's saved

Run check 4 in `checks.md` right away. It also covers what to look at when a text gets no answer.
