# ESTATE OS v2 — security & quality audit (what was checked, what is still a limit)

## Checked and verified by automated tests (npm test, 64 checks + in-app engine + Excel + browser UI)
- Authentication: register/login/logout, wrong password rejected, login rate-limit (8 tries / 10 min), expired sessions purged at start.
- Authorization / user isolation: every query filters by user_id; tests prove user B cannot read, edit, delete or link user A's properties, clients, photos, campaigns, visits, expenses, memory, AI settings.
- Database: parameterised SQL only; column names come from whitelists; foreign keys ON; migrations are additive (ALTER ... in try/catch) and tested on a v1.2 database.
- Input validation: numbers, enums, dates, emails, phones, percentages (0-100), BHK limited to 2/3/4, imports limited to 2000 rows per file and report skipped rows with reasons.
- File upload: photos must be JPEG/PNG/WebP data URLs, <= ~650 KB each (resized on the phone), max 10 per property; non-images rejected.
- API: JSON bodies capped at 20 MB (backup restore), nosniff / no-store headers, X-Frame-Options on pages.
- Secrets: Gemini key never returned by the API, never written into backups, redacted from error messages. No key is hardcoded.
- Output safety: all user text is HTML-escaped in the UI; Excel/CSV exports neutralise formula injection (=, +, -, @).
- Backup/restore: transactional (all-or-nothing), needs explicit confirmation, remaps ids, tested round-trip including photos, campaigns, expenses, visits, memory.

## Known limits (be aware)
- Termux/web mode serves plain HTTP on localhost. Do not expose the port on public Wi-Fi without HTTPS.
- Standalone app: data lives inside the app; uninstalling deletes it. Use Settings -> Download backup. Passwords there are hashed with iterated SHA-256 (not scrypt) because the app runs in a WebView; it protects the login screen, not the device storage.
- The Gemini key is stored in plain text in the local database (protected by Android app sandbox only). Anyone who can unlock the phone and use the app can use the key.
- AI features send the text you ask about to Google (Gemini). Turn AI off in Settings to stop that.
- Password reset by e-mail is not possible without an e-mail service (architecture only). Roles (owner/agent/viewer) and plans (free/pro/business) are stored and shown but not enforced; billing is not active.
- WhatsApp is never read or sent automatically: you paste Housing.com enquiry text, and use wa.me links to chat. Reminders are phone notifications from the installed Android app (not web push).
- The signing key for the APK is stored in the GitHub repo by the workflow: make that repo private.

## v2.2 additions
- Problem report: built on the phone; names, phone numbers, e-mails and API keys are redacted from messages and notes; it lists only version, device, record counts, self-test results and recent error texts. Error log keeps the last 30 entries on the device only.
- Call outcomes: validated enum, per-user isolation, dates validated; the app never reads your call log (it only asks you how the call went when you return).
- Dates: "today" for follow-ups now uses the phone's local date (previously UTC, which was wrong between 00:00 and 05:30 IST).
