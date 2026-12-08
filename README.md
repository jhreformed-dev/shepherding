# Shepherding

A home-screen app for pastoral shepherding and visitation at Heritage Presbyterian Church.

This repository holds only the app's code. No names, addresses or notes are stored here. The list lives in a private Google Sheet, and the app reads and writes it through a script inside that Sheet.

## What it does

- **Today:** visits and follow-ups due, birthdays, anniversaries and dated items coming up, who to reach out to, and who is due a visit.
- **Visits:** schedule, change, cancel, and mark visits done with notes and follow-ups. A rotation shows who is most overdue.
- **People:** each household's people, birthdays, anniversary, address, phone, notes, items of note and history.
- **Areas:** households grouped by town, with trips planned across several stops at once.
- **Worship:** plan each Lord's Day (Call to Worship, psalm or hymn from the Treasury song list, Law and Pardon, catechism questions in order, readings, sermon, prayer lines). It warns when a song or psalm repeats too soon.
- **Connect cards:** the form on the church site files each card in an inbox here. Nothing changes in the list until the pastor applies or dismisses it.
- **Calendar:** each scheduled visit goes on the Church calendar as a private event.
- **Notifications:** a morning list at 7:15 AM, a weekly report on Mondays, and a reminder about an hour before each visit. These go through OneSignal to the pastor's phone only.

## Files

- `index.html`, `app.js`, `sw.js`, `manifest.webmanifest`, and the icons make up the app, served by GitHub Pages.
- `apps-script/Code.gs` is the script that goes inside the Google Sheet.

## Setting up the Sheet script (once, at a computer)

1. Open the Shepherding Sheet. Choose **Extensions > Apps Script**.
2. Replace everything in `Code.gs` with this repository's `apps-script/Code.gs`, then save.
3. Reload the Sheet. Choose **Shepherding > Set up** and approve the permissions.
4. In the script editor, choose **Deploy > New deployment**. For the type, choose **Web app**. Set Execute as **Me** and Who has access **Anyone**, then choose **Deploy** and copy the Web app URL.
5. In the Sheet, choose **Shepherding > Connect the app** and paste the URL. The connection code appears, and it is also saved on the Sheet's **Connect** tab.
6. Choose **Shepherding > Set OneSignal key** and paste a REST API key from OneSignal (Settings > Keys & IDs).
7. On the phone, open the app, go to Settings, paste the connection code, and turn on notifications.

## Updating the script later

Paste the new code and save. Then choose **Deploy > Manage deployments**, click the pencil icon, set Version to **New version**, and choose **Deploy**. This keeps the same URL, so the phone stays connected.

## Notes

- Notifications share the OneSignal service worker of the Heritage PCA app (`/Family-worship/push/onesignal/`). If that repository is renamed, update `PUSH_PATH` in `app.js`.
- After changing `app.js`, bump `?v=` in `index.html` and `VERSION` in `sw.js`.
