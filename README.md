# DRBG site

Don Reynolds Baseball Group: public website, Player Portal, one-page player reports, and the scout portal.

Live: https://drbg-reports.netlify.app (Netlify project `drbg-reports`)

## What's where

| Path | What it is |
|---|---|
| `public/index.html` | Website: home, grading, sample report, founder, Player Portal (`/#portal`) |
| `public/report/index.html` | One-page player report (`/report/?p=<id>`) and the scout portal (`/report/#list`) |
| `public/players.js` | Built-in reports (the original DRBG players), same shape the scout portal saves |
| `netlify/functions/api.mjs` | Back end: sign-in, reports, publishing, scouts (`/api/*`) |

## How the scout portal works

1. A scout signs in at `/report/` (footer link "Scout portal").
2. "+ New report" opens the five-step form: Player, Bio, Grades, Summary, Development plan. It saves to the server as you type.
3. Scouts can "Send to Don for review". Admins (Don, Sean) can Publish.
4. Published reports appear in the Player Portal and at `/report/?p=<id>`.

Roles: `admin` can publish, unpublish, delete anything and add scouts. `scout` can write drafts, see their own reports, and send them for review.

Grading follows Don's forms: 6 athletic tools plus 7 baseball tools (position players) or 7 pitching tools (pitchers), each 1 to 5 with the 20–80 equivalent shown. Section average = total / tools graded; OFP = overall average rounded. NE (not evaluated) tools are left out.

## Data

Stored in Netlify Blobs, store `drbg`:
- `users/<username>`: name, role, scrypt password hash, session version
- `reports/<id>`: report data, status (`draft`, `review`, `published`), author, timestamps

## Environment variables (Netlify > Project configuration > Environment variables)

| Name | Purpose |
|---|---|
| `SESSION_SECRET` | 32+ random characters used to sign sign-in cookies. Changing it signs everyone out. |
| `SETUP_TOKEN` | Only used once, to create the first accounts with `POST /api/setup`. Delete it afterwards. |

## Adding scouts

Signed in as an admin, open "Scouts (admin)" under the report list, enter a username, name, role and a temporary password, and share it with them. They can change it under "Change my password". Re-adding an existing username resets their password and signs them out.

## Local development

```
npm install
npx netlify dev
```

## Deploys

Connect this repo to the Netlify project (Project configuration > Build & deploy > Link repository) and every push to `main` deploys. Build settings come from `netlify.toml`.
