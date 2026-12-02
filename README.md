# ESTATE OS — standalone Android app
Runs fully on the phone: no Termux, no server, no internet. Data is stored inside the app (SQLite via sql.js, saved in the app's storage).
Build: push to GitHub (branch main) → Actions → "Build ESTATE OS APK" → download artifact → install app-debug.apk.
To update the app UI/logic: copy new files into `web/` (server.js, ai.js, public/*), commit and push.
IMPORTANT: uninstalling the app deletes its data. Use Settings → Download backup regularly.
