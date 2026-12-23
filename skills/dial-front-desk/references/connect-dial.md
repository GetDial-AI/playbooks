# Connecting to Dial

Give the owner only the path for the assistant you're running in.

## No account yet

They can create one while connecting (below), or first at:
https://getdial.ai/onboarding?utm_source=x&utm_medium=social&utm_campaign=front_desk_skill

New accounts start with $5 of credit and need no card. Sign-up asks for an email and a phone number of their own that gets texts.

## Chat assistants (no install, no key)

Dial's server address is `https://getdial.ai/mcp`. After adding it, they sign in or create an account in the browser window and allow access.

- **Claude**: Settings > Connectors > Add custom connector. Name it Dial, paste the address, add, then Connect. On Team and Enterprise plans an organization owner adds it first.
- **ChatGPT**: on the web app, Plugins > Add custom MCP server.
- **Grok Bot and Meta Muse**: they can ask in chat: "Add the custom MCP server https://getdial.ai/mcp".
- **Perplexity**: add a custom MCP connector, type Remote.
- **Gemini CLI**: `gemini mcp add --transport http dial https://getdial.ai/mcp`

If the sign-in window doesn't open, a pop-up blocker is the usual reason. If the Dial tools don't show up after connecting, have them turn Dial on in the chat's tools menu or start a new chat and say "set up my receptionist" again.

Menus move. Current steps: https://docs.getdial.ai/integrations/ai-assistants/overview

## Agents with a terminal (Claude Code, Cursor, Codex and others)

Ask before installing. It needs Node 22+ and git.

```bash
curl -fsSL https://getdial.ai/install | bash
dial doctor --json
```

Follow the `nextStep` that `dial doctor` returns until it says `ready`. Usually:

```bash
dial auth login owner@business.com
dial auth verify-otp --code 123456 --agent claude-code
# new accounts only, with the owner's own mobile:
dial auth register-number +14155550123
dial auth verify-otp --number --code 123456
```

Use your own agent's name after `--agent`. Dial stores the key itself; never print or copy it. Full steps: https://getdial.ai/skills.md

A Claude chat connects fine, but texts to her need a listener on top. See `listener.md`.

## If it can't be connected here

Some assistants don't support custom servers. You can still do steps 2 and 3, write the instruction and hand it over: the owner can take it to an assistant that supports Dial. Say plainly that she isn't live yet.
