# profile/

Your personal data. The real files are **gitignored**; only the templates and this README are committed.

| File | What it's for | Set up with |
|---|---|---|
| `profile.md` | Who you are. The LLM reads it to write email drafts and may only claim what's written here. | `cp profile/profile.example.md profile/profile.md`, then replace every `<…>` placeholder |
| `preferences.yaml` | Which posts to keep, and email sending limits | `cp profile/preferences.example.yaml profile/preferences.yaml`, then edit |
| `resume.pdf` | Optional backup copy. It isn't attached: emails link your Drive resumes from `email.yaml` | Copy your resume here, named `resume.pdf` (PDF, under 10 MB) |
| `email.yaml` | Phase 3 drafts: resume Drive links (+ which roles each fits), signature title, subject and body template | `cp profile/email.example.yaml profile/email.yaml`, then paste your Drive links |

## More than one person (030)

The files above (directly in `profile/`) are the **default** profile. A second job seeker gets a folder
`profile/<id>/` (e.g. `profile/friend/`) with the same files: add it on **Setup → Profiles → Add profile**, or
create the folder by hand. Each profile has its own database (`data/profiles/<id>.db`), filters, Accept / Reject,
drafts and Gmail (`GMAIL_USER__<ID>` in `server/.env`). Posts the extension captures go to every profile. The
`*.example.*` templates here are shared by all profiles.

The UI's **Profile setup** card (http://localhost:5173) and `GET /api/health` show which files are ready and what to fix. Edits are picked up within a few seconds, with no restart needed.
