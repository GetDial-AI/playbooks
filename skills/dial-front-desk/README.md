# Front desk receptionist

Give your business a receptionist who answers calls, SMS, iMessage and WhatsApp on one [Dial](https://getdial.ai/?utm_source=github&utm_medium=referral&utm_campaign=front_desk_skill) number. This is a skill: your AI assistant reads it and sets everything up with you.

It's made from Nicky, the AI assistant who answers the line at Dial.

## What happens

Your assistant takes you through five steps, does most of the work, and checks each one before moving on:

1. Sign up or log in to your Dial account
2. Pick your receptionist's gender and name (it suggests a few)
3. Connect your docs and website (it drafts the facts, you correct them)
4. Turn on the listener, so texts get answered
5. Test everything with a real call and a real text

At the end you get a short report of what's working. Later, say "check my receptionist" to get it again.

## Install

**Claude:** download [`dial-front-desk.skill`](./dial-front-desk.skill) and add it to your skills. Then say "set up my receptionist".

**Claude Code, Cursor, Codex and other coding agents:**

```bash
npx skills add GetDial-AI/playbooks --skill dial-front-desk
```

**Any other assistant that can open links:** send it this message:

> Read https://github.com/GetDial-AI/playbooks/tree/main/skills/dial-front-desk and set up my front desk receptionist.

## What you need

- An AI assistant that can connect to Dial ([list](https://docs.getdial.ai/integrations/ai-assistants/overview)).
- A Dial number. Calls work on the smallest one. iMessage and WhatsApp need a bigger one, which you can buy yourself in the dashboard. See [pricing](https://getdial.ai/pricing?utm_source=github&utm_medium=referral&utm_campaign=front_desk_skill).

## Good to know

- Calls are answered by Dial's voice agent, day and night. Texts are answered by your own assistant, through a listener the skill sets up with you. It covers Claude, ChatGPT, Grok Bot, agents on your computer and your own server.
- Your docs are read once, not watched. When your hours or prices change, tell your assistant.
- Dial records and transcribes calls. Rules on telling callers differ by place, so check yours.

If it's useful, a star helps other people find it.
