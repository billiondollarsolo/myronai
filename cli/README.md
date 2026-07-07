# @myronai/cli

Command-line interface for [MyronAI](https://github.com/billiondollarsolo/myronai) — an open-source, self-hosted **agent-native email** platform (an AgentMail alternative).

A thin, scriptable wrapper over the MyronAI API. Great for ops, demos, and shell automation. Installs the `myronai` command.

## Install

```bash
npm i -g @myronai/cli
```

## Auth

```bash
export MYRONAI_API_KEY=sk_...        # or pass --api-key <key>
export MYRONAI_API_URL=http://...    # optional; default http://localhost:8787 (or --api-url)
```

No credentials yet? Self-provision an inbox and API key:

```bash
myronai onboard
```

## Usage

Every command prints JSON to stdout, so pipe it into `jq`.

```bash
myronai whoami

# Inboxes
myronai inbox list
myronai inbox create --display-name "Support agent"
myronai inbox delete <id>

# Messages
myronai message list <inboxId>
myronai message get <threadId>
myronai message send <inboxId> --to a@b.com --subject "Hi" --text "hello"
myronai message reply <messageId> --text "on it"
myronai message reply-all <messageId> --text "thanks all"
myronai message forward <messageId> --to c@d.com
myronai message search "invoice"
myronai message wait-for-code <inboxId> --from-domain github.com
myronai message attachments <messageId>
myronai message delete <messageId>

# Drafts
myronai draft list <inboxId>
myronai draft get <id>
myronai draft create <inboxId> --to a@b.com --subject "Hi" --text "draft"
myronai draft send <id>
myronai draft wait <id>          # wait for human approval
myronai draft delete <id>

# Labels
myronai label list <inboxId>
myronai label create <inboxId> --name "vip"
myronai label delete <inboxId> <labelId>

# Webhooks
myronai webhook list
myronai webhook create <url>
myronai webhook deliveries <id>
myronai webhook delete <id>

# Domains
myronai domain list
myronai domain records <id>
myronai domain zone-file <id>

# Threads
myronai thread get <id>
```

Run `myronai <command> --help` for the full option list of any command.

## License

MIT
