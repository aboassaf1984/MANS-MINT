# Mansour Maintenance

Maintenance Management module for Mansour Holding Group (Jeddah). It covers maintenance requests, multi-level approval, work orders, field execution by technicians, costs, procurement handoff, scheduling and dashboards. Project management is out of scope: this module only exchanges master data and events with the Project Management module (see [docs/INTEGRATION.md](docs/INTEGRATION.md)).

- **Languages:** Arabic (default, RTL), English, Urdu (RTL). All text comes from `shared/locales/{ar,en,ur}.json`, and `npm run check:i18n` enforces this.
- **Dates and money:** Dates show Gregorian + Hijri (Umm al-Qura) by default, switchable per user. Amounts are in SAR with 15% VAT (VAT is a setting). Times are Asia/Riyadh.
- **Clients:** a responsive web app for office roles and a mobile-first technician screen that works offline. Attendance, task accept/decline/start/progress/complete, materials and photos are queued on the device and synced when the network returns.

## Run it

Easiest: install Node.js from nodejs.org, then double-click `start-windows.bat` (Windows) or `start-mac.command` (Mac). It creates the demo data on first run and opens the browser.

Requires **Node.js 22.5 or later**. Run `npm install` once (the start scripts do it for you). The only dependency is the official Anthropic SDK, used for the optional AI features. Storage, HTTP and tests use `node:sqlite`, `node:http` and `node:test`.

```bash
npm run seed
```

```bash
npm start
```

Open http://localhost:3000. Every demo user has the password `Passw0rd!`.

| User | Role / scope |
|---|---|
| `admin` | System administrator |
| `req.redsea`, `req.tahlia`, `req.factory` (Urdu UI) | Requester, own branch |
| `req.hq` | Requester, whole company |
| `mm.manager` | Maintenance manager: all teams and branches |
| `tl.hvac`, `tl.elec`, `tl.general` | Team leaders |
| `planner` | Planner / dispatcher |
| `tech.imran`, `tech.bilal`, `tech.yousef`, `tech.rizwan`, `tech.joseph`, `tech.saeed` | Technicians (day and night shifts) |
| `procurement`, `finance`, `pm`, `exec` | Procurement, Finance, Projects Manager, Executive |

The seed creates 7 Jeddah sites. Malls only allow work from 00:30 to 07:30, and the factory runs 24/7. It also adds assets, teams, skills and shifts, plus a few requests at different stages, including one closed and rated work order.

```bash
npm test
```

```bash
npm run check:i18n
```

## Clean start (your real data)

When you are ready to stop using the demo data, double-click `clean-start-windows.bat` (Windows) or `clean-start-mac.command` (Mac), or run `ADMIN_PASSWORD=... npm run fresh`. It:
1. stops the system if it is running;
2. copies the current `data` folder to `data-backup-<date>`, so nothing is lost;
3. creates an empty system with the company, the built-in roles, skills and work categories, and one `admin` account with the password you choose.

Then, under **Administration**: add the sites (each gets a "General area"; add more areas such as floors), the maintenance teams (which sites and which kinds of work each covers), and the users. When you add a user you pick their role; a requester is linked to a site and a team leader to a team. For technicians, tick their team, set their skills and use the day or night shift button for their working hours.

## Put it on the internet (Render)

`render.yaml` describes the whole deployment. On [Render](https://render.com): **New → Blueprint**, connect GitHub and choose this repository. Render asks for:
- `ADMIN_PASSWORD`: password of the first `admin` account (8+ characters). On the first start the server creates an empty system with the company and this account.
- `ANTHROPIC_API_KEY` (optional): turns on the AI features.

It runs in Frankfurt on the Starter plan with a 5 GB disk for the database and photos (about 8 USD a month in total). Every push to `main` redeploys automatically, and the data stays on the disk. The site gets an https address such as `https://mansour-maintenance.onrender.com`, which phones need for the camera and GPS. A custom domain can be added in Render's settings.

## Forgotten password

On the computer that runs the system, double-click `reset-password-windows.bat` (or `reset-password-mac.command`), or run `NEW_PASSWORD=... node server/db/reset-password.js [username]`. It sets a new password (for `admin` by default), re-activates the account and clears login lockouts. On Render, add the environment variable `RESET_ADMIN_PASSWORD` with the new password, wait for the restart, sign in, then delete the variable.

## Configuration

Business rules are stored in the database and edited by an administrator under **Settings**, not in env vars. These include the approval thresholds (Finance > 5,000 SAR, Projects Manager > 25,000 SAR), overrun tolerance, SLA hours per priority, VAT, labour rate, the photo-on-completion rule, attendance geofence and grace period, and scheduler weights. Every change is audited.

Infrastructure is configured with environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 3000 | HTTP port |
| `DB_FILE` / `UPLOAD_DIR` | `data/maintenance.db` / `data/uploads` | Storage |
| `AUTH_SECRET` | dev value | Token signing (**required** when `NODE_ENV=production`) |
| `TOKEN_TTL_HOURS` | 12 | Session length |
| `INTEGRATION_SECRET` | dev value | HMAC for inbound/outbound events and the event feed key (**required** in production) |
| `INTEGRATION_OUTBOUND_URL` | – | Optional push target for outgoing events |
| `EMAIL_TRANSPORT` | `log` | `log` or `smtp` (`SMTP_HOST`, `SMTP_PORT`=465, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`) |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | – | WhatsApp Business Cloud API. Without them, messages are logged (dry run) |
| `WHATSAPP_API_BASE`, `WHATSAPP_TEMPLATE_PREFIX` | Graph v20.0, `mm_` | |
| `PUBLIC_BASE_URL` | http://localhost:3000 | Links in emails |
| `ANTHROPIC_API_KEY` | – | Enables AI triage and smart scheduling. Without it the AI buttons show a "not set up" message and everything else works. On your own machine you can sign in with `ant auth login` instead of using a key; otherwise create a key in the Claude Console. AI usage is billed by Anthropic. |
| `AI_MODEL` | `claude-opus-5-5` | Claude model used for AI features |
| `DISABLE_WORKERS` | – | `1` turns off the notification and event workers |

WhatsApp only allows template messages for business-initiated chats. The templates must be approved in Arabic, English and Urdu under the names `mm_<template>`, with the body variables listed in [docs/INTEGRATION.md](docs/INTEGRATION.md#whatsapp-templates).

## Layout

```
server/
  index.js, app.js, workers.js     HTTP server, static files, background workers
  routes/api.js                    all REST routes (each one checks permissions)
  domain/                          business logic: requests, workorders, field, scheduler,
                                   procurement, masterdata, admin, dashboard, integration
  lib/                             db, rbac, auth, audit, settings, i18n, events, notify/, time, money
  db/schema.sql, seed.js, rbac-defaults.js
public/                            SPA (no build step): index.html, sw.js, styles.css, js/
shared/locales/                    ar.json, en.json, ur.json (used by server and client)
scripts/check-i18n.js
test/                              workflow, rbac, field/offline, scheduler, integration
docs/                              ARCHITECTURE.md, INTEGRATION.md
```

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the workflow, permission model, offline sync and scheduler.
