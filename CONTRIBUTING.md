# Contributing to Global TG Manager by jedcx

Start with [the local server](server.mjs), [the Telegram client](telegram.mjs), and [the browser app](public/app.js). The local database queries are in [the store](storage.mjs).

## Report a bug or suggest a change

Open an issue with your OS, Node.js version, the steps to reproduce it, and what you expected to happen. When reporting a lookup issue, use a public link or a made-up example you can share. Keep your session file, API hash, login codes, and local data out of issues and pull requests.

## Send a change

Fork the repo, make a branch, and keep the pull request focused. Follow the setup steps in [README.md](README.md) and describe what you tested.

- Start the app and try one public search or chat link.
- For folder or filter changes, check that the visible rows and the export agree.
- Telegram sign-in is only needed for lookups and permission checks.

Send source changes and the lockfile if a dependency changes.
