# Channels and numbers

## Which number carries what

Prices are from getdial.ai/pricing.md, read December 2026. Read the page again before quoting them. The dashboard's form has the final price.

| Setup | Calls | SMS | iMessage | WhatsApp | Per month |
|---|---|---|---|---|---|
| **Full package** (All channels) | yes | yes | yes | yes | $300 |
| Local + iMessage | yes | yes | yes | no | $250 ($35 + $215) |
| Virtual | yes | after registration | no | no | $1.50 |

Usage comes on top: calls are $0.13 a minute with Dial's AI voice.

- **Full package**: the owner can buy it alone, no approval needed. On https://getdial.ai/dashboard/numbers they press Add number and switch on both iMessage and WhatsApp. The form shows the total before they pay. SMS and iMessage work right away, calls take a few minutes, and WhatsApp registers in the background.
- **Adding WhatsApp later**: on the same page, open the number's three-dot menu and press Add WhatsApp. It works on Local numbers, with or without iMessage, not on Virtual ones. With iMessage already on, it brings the total to the full package price.
- **WhatsApp without iMessage** ($150) has SMS and WhatsApp but no calls in the dashboard. For a receptionist who answers the phone, take the full package.
- **Local + iMessage**: buy with `purchase_number` and `capabilities: ["sms","call","imessage"]`. Calling finishes setting up a little later. Wait for `setupStatus: ready` before the call test.
- **Virtual**: calls work right away. It can't text US numbers until its carrier registration (10DLC) is approved: $25 once, 3 to 5 business days, done in the Dial dashboard. Until then, replies to US texts don't arrive, so launch it for calls only.
- A plain **Local** number can be SMS only. For a receptionist, check that `call` is in the capabilities.
- iMessage can't be added to a Virtual number. Moving up means a new number, so an owner who expects to want iMessage or WhatsApp should decide before printing the number anywhere.

A new account starts with $5 of credit. That's enough to try calls on a Virtual number. The bigger setups need a top-up, which the owner does at https://getdial.ai/dashboard/billing.

`purchase_number` can't buy all four channels in one go. For the full package, send the owner to the dashboard form above, or buy Local + iMessage with the tool and have them press Add WhatsApp on that number. Either way, `whatsapp.status` in `list_numbers` turns to `ready` when it's done.

Calls are answered by Dial. For texts, set up a listener: see `listener.md`.
