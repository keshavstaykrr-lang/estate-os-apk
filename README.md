# ESTATE OS 2.1 — standalone Android app
Runs fully on the phone: no Termux, no server. Data is stored inside the app (SQLite via sql.js).
Build: push to GitHub (branch main) → Actions → "Build ESTATE OS APK" → download artifact → install app-debug.apk.
To change the app: update files in `web/` (server.js, ai.js, public files), commit, push.
Uninstalling the app deletes its data — use Settings → Download backup regularly.
See web/AUDIT.md for security notes.
