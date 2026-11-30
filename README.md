# Comment Bot

A free comment-to-DM bot for Instagram and Facebook. When someone comments your keyword, it replies to their comment and sends them a DM with your link. It runs on Cloudflare's free plan, so there's nothing to pay and your computer can stay off.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/manilla-buch/comment-bot)

- Works on Instagram and Facebook with one setup
- Several keywords, each with its own link
- Rotating public replies, DM texts and button texts, so it doesn't look automated
- Counts comments, DMs and link clicks
- Everything is managed on a simple admin page, no code editing

## Set it up

- [Setup guide](docs/setup-guide.md): about 30 minutes, step by step
- [Let Claude do it](docs/claude-prompt.md): a prompt that has Claude click through the setup with you

## Limits

One message per comment. Multi-step chats, follow checks and follow-up messages need Meta's App Review, which this bot doesn't use.

## Privacy

The bot stores comment IDs and link clicks for 30 days, then deletes them. No names or message content are stored. Your settings live in your own Cloudflare account.
