# Global TG Manager by jedcx

Global TG Manager is a local web app for finding and organizing Telegram links. Search for public groups, channels, and bots by keyword, open a Telegram folder link, or scan a chat you can read for links shared in its messages.

## get it running

1. Install [Node.js 24 or newer](https://nodejs.org/) and clone or extract the project.
2. Double-click `START-WINDOWS.cmd`. It installs the app's dependencies on first use and opens the app. If the tab doesn't open, go to [http://127.0.0.1:8790/](http://127.0.0.1:8790/).
3. Click **Configure Account**. Get your API ID and 32-character API hash from Telegram's [API development tools](https://my.telegram.org/apps).
4. Enter the ID and hash. Choose your country code and enter your phone number. Click **Send OTP**, enter the code Telegram sends, then click **Confirm**. Enter your two-step verification password if asked.

Keep the terminal open while using the app. Press **Ctrl+C** there to stop it. You can also sign in from the terminal with `CONNECT-TELEGRAM.cmd`. If pasting the hash into the Windows console gives you trouble, try right-clicking or pressing **Shift+Insert**, then press **Enter** when the counter shows **32/32**.

## find telegram links

| what you enter | where to put it | what the app looks for |
| --- | --- | --- |
| keyword or phrase | **Search Telegram** | public results from telegram's global search |
| `t.me/addlist/...` link | **Search Telegram** | chats shared in that folder |
| chat, invite, post, or comment link | **Search Telegram** | the linked chat or message, plus telegram links it can read there |
| group or channel link, or a username | **Scan Chat** | telegram links and mentions found in the chat's available history |

Keyword search requests up to 100 matches. Telegram may return fewer, and the app has no next page for keyword results. A direct chat or invite lookup can search up to 50 recent messages. **Scan Chat** can read up to 1,000 messages per batch. When **Scan older messages** appears, use it for the next batch. Keep the links you want first because the next batch replaces **Search Results**.

The app reads what your signed-in account can access. Private chat and message links need that account to have access. Private entries from a shared folder may appear without a link you can copy. The app can read links in message text, buttons, and mentions. Group names and member or subscriber counts appear when Telegram provides them. A dash means the count is unavailable.

## sort, save, and export

- Use the type filters to show **Groups**, **Channels**, **Bots**, **Other**, or **All**. Use the search box in a results or folder view to find a name, username, or link. Click a sortable column heading to cycle through both sort directions and the default order.
- **Move** adds a row to **Temporary Folder** for the current session. Its orange **temp** tag can appear next to a permanent folder label. The **Temporary** switch in Added or Saved Folder shows the tags and moves those rows up in the default order. A column sort takes priority.
- **Add**, **Save**, and **Remove** file a row in **Added Folder**, **Saved Folder**, or **Trash Bin**. They stay after you close the app and show up with the same label if you find them again. Use **Add** or **Save** from Trash Bin to file an entry again.
- Bulk buttons follow the selected Telegram type and skip removed entries. Review and confirm before transferring. Text search and permission filters narrow the rows shown and exported. Use **Copy Links** or **Download .txt** to export the displayed links once each, or use the copy icon by a name for just that link.
- **Clear Search** clears your current results and scan position. Clearing a folder asks you to confirm. Clearing a permanent folder deletes its entries. Temporary Folder clears when you reload or close the page.
- **History** saves completed searches and scan batches with their result counts. New runs appear at the top. **search** or **scan** runs the same input again and moves that History row to the bottom. **delete** removes the History row.

## check group permissions

In **Added Folder** or **Saved Folder**, click **Refresh Permissions** for the groups you filed. The app checks the group's default permissions. Green means text, photos, or videos are allowed. Red means they're blocked. Unknown permissions have no badge.

**direct join** means admin approval is unnecessary. Bots can still restrict you after joining. **join request** means you need admin approval. A pink **stars** badge shows that the group can charge Stars for sending messages. Use **Permission filters** to narrow the folder by these badges.

Permission checks run when you start a refresh. The app skips groups with known posting badges. If Telegram pauses the checks, wait for the countdown to end and click **Continue Permissions Refresh** for pending groups.

## switch accounts or update

- To switch accounts, open **Reconfigure Account** and sign in with the other account's details. The app keeps your current sign-in until the new one is verified. Use **Sign Out** and confirm to remove the local session. Your folders and History stay stored.
- Before updating, stop the app and copy the whole `.data` directory from the old project folder to the new one. `.data/groups.sqlite` holds folders and History. `.data/telegram-session.json` holds the Telegram login. Keep the session file private and out of GitHub.
- If Telegram ends the session, use **Configure Account** or `CONNECT-TELEGRAM.cmd` to sign in again. If the port is already in use, close the old app terminal and start the new copy.

## run from a terminal

The same commands work from the project folder on Windows, macOS, and Linux. Use the middle command if you want to sign in from the terminal.

```sh
npm ci --ignore-scripts
npm run sign-in
npm start
```

The local server uses [Teleproto](https://docs.teleproto.dev/) to talk to Telegram. `server.mjs` runs the app, `telegram-links.mjs` reads links from chats, and `storage.mjs` manages folders and History.

See [CONTRIBUTING.md](CONTRIBUTING.md) if you want to report an issue or send a change.

## development timeline

- started with keyword search for public telegram groups. added channels, bots, and other results by type.
- added search by folder, chat, and message links. added a separate scan for links in chat history.
- added temporary and permanent folders, link exports, and a history tab for repeating earlier searches and scans.
- added account setup in the app and group permission checks in added and saved.
- 2026-12-03 · added the mit license to the local and github packages.
- 2026-12-03 · started keeping this development timeline in the readme.
- 2026-12-03 · updated the readme with a plain guide to setup and the main features.

## License

The Global TG Manager app code is under the [MIT License](LICENSE). Keep the license notice when you share the code. The bundled fonts and country-code data keep their own notices.
