# Architecture

## Overview

The app is a single Node process (`server/index.js`) that serves the REST API under `/api` and the SPA under `/`, backed by one SQLite file in WAL mode. Business logic lives in `server/domain/*` and works the same way for every caller: the browser, the offline sync endpoint, integration events and the seed all go through these functions. That means permissions, audit, notifications and events can't be skipped.

A background worker (`server/workers.js`) does two jobs. It is woken right after each commit and also runs every 15 s:
- it sends queued notifications by email and WhatsApp, with retries and backoff;
- it pushes outbox events when `INTEGRATION_OUTBOUND_URL` is set.

Conventions:
- Money is stored as integer **halalas** and sent through the API as SAR decimals.
- Timestamps are ISO-8601 UTC.
- Times of day (site hours, shifts, access windows) are Asia/Riyadh local, which is a fixed UTC+3.
- Record ids are integers; event ids and offline op ids are UUIDs. Human references are yearly sequences: `MR-2026-000123` (request), `WO-…`, `QT-…`, `MO-…`.
- Every create, update, approve, reject and assign writes to `audit_log` (who, when, IP, before → after) **in the same transaction** as the change. You can see it in the UI per entity and in Admin → Audit log.

## Entities

```
Company ─< Branch/Site ─< Location ─< Asset ── asset history = its work orders, costs, ratings
             │  site_hours, site_access_windows (mall windows), travel_times, lat/lng
Request ──(approved)──> Work order ─< Task ── assigned to Technician (Team)
                         ├─ materials (wo_materials) ─┐
                         ├─ labour (labor_entries) ───┼─> cost_lines → actual_cost vs approved_budget
                         ├─ other / vendor costs ─────┘
                         ├─ attachments (before / after / document photos)
                         └─ rating (1–5 + comment, from the requesting branch)
Supplier ─< Quotation ─< lines        Material order (to procurement)
Team ─< members, coverage (branch × category), Technician skills (level 1–3), shifts, leave, attendance
```

Assets, branches, locations, companies and suppliers have `source` (`local` | `master`) and `external_ref`. When master data comes from the shared service, local edits to those fields can be blocked with the `masterdata.allow_local_edit` setting.

## Approval workflow

```
submitted ──TL approve (estimate)──┬─────────────────────────────> in_progress (work order created)
    │                              ├─ est > Finance threshold ─> pending_finance ─> …
    │                              └─ est > PM threshold ──────> pending_finance ─> pending_pm ─> …
    └─ reject (reason required) ──> rejected            requester may cancel before approval
```

- The **Team Leader** of the team routed by `team_coverage` (branch × category) reviews first. They enter the estimated cost and minutes, and may correct the priority, skill or team. A rejection must include a reason.
- The steps needed are computed from the estimate against `approval.finance_threshold` and `approval.pm_threshold`, which are settings. The PM threshold must be ≥ the Finance one, and an amount above the PM threshold goes through Finance and then PM.
- Nobody can approve their own request (`errors.self_approval`).
- After the last approval, a **work order** is created with `approved_budget` set to the estimate and an SLA due time from `sla.hours[priority]`.
- The **planner** (or the scheduler) assigns a technician and slot, which creates a **task**. The technician accepts or declines (with a reason), starts, adds progress notes and materials, and completes. Completion needs an "after" photo when `completion.require_photo` is on. Labour time is recorded automatically from start to completion.
- The **Team Leader** approves the completion, or rejects it and the work order returns to the technician.
- The **requester** confirms and rates it (1–5), which closes both the work order and the request. They can dispute it instead, which reopens it.
- **Cost overrun:** when actual cost goes over `approved_budget × (1 + overrun_tolerance_pct)`, the work order is flagged `overrun_status = pending` and the **Projects Manager** must approve or reject it with a reason. Closing is blocked until it is approved. This applies to every overrun, whatever the amount.

Each step sends notifications to the next actors **in-app** right away, and by **email** and **WhatsApp** (a template message in the recipient's language) if the user has opted in and the channel is enabled in settings. Notifications are queued in the same transaction as the step, so a failed delivery never rolls back the business change.

## Roles, permissions and scope

`server/lib/rbac.js` handles access. A user has one or more **role assignments**, each with a scope: `all`, `company:<id>`, `branch:<id>` or `team:<id>`. Each role grants a set of **permissions**, each with a mode:

| Mode | Meaning |
|---|---|
| `all` | any record |
| `scope` | records inside the assignment's company / branch / team |
| `own` | records the user created |
| `assigned` | records with a task assigned to the user |

Administrators edit the matrix in **Admin → Roles & permissions**. The defaults are in `server/db/rbac-defaults.js`: the Requester sees only their branch, a Team Leader their team, a Technician only work assigned to them, and an Executive is read-only.

Enforcement happens at the API:
- `authorize(user, perm, resource)` runs on every action.
- `scopeFilter(user, perm)` adds SQL `WHERE` conditions to every list, so out-of-scope rows are never returned.
- The UI hides what you can't do, but only as a convenience.

`test/rbac.test.js` checks this by calling the API directly.

Authentication:
- Passwords are hashed with scrypt.
- Tokens are HMAC-signed with an expiry and a per-user `token_version`, so "log out everywhere" and disabling a user revoke them.
- Login attempts are throttled.

## Offline technician app

- The app shell is cached by the service worker (`public/sw.js`). API GETs fall back to the last cached response.
- Every field action gets a client `op_id` and the device timestamp. It is written to an IndexedDB queue (`public/js/offline.js`) and the UI updates optimistically.
- Photos are compressed on the device (≈1600 px, JPEG) and queued as uploads with their own op id.
- When the network is back, the queue is sent in order. Ops are batched to `POST /api/sync` and uploads go one at a time with `X-Op-Id`. Each op is applied in its own transaction and recorded in `client_ops`, so a retry after a dropped connection returns `duplicate` and nothing runs twice. If an op is no longer valid (for example, the task was reassigned meanwhile), it comes back as `rejected` with a translated reason, which is shown to the technician.
- The device timestamp is kept as the action time. It is bounded so it can't be in the future, can't be older than `attendance.max_backdate_hours`, and can't be earlier than the record it acts on, such as the task's assignment.
- Attendance check-in/out records GPS position and accuracy and matches the nearest site within `attendance.geofence_m`. A check-in outside the geofence is recorded and flagged, not refused.

## Field work, crews and the team board

- **Timeline per task:** `departed_at` ("on my way", the requester is notified) → `arrived_at` (GPS; distance to the site is stored) → `started_at` (the lead must write a diagnosis and upload a "before" photo, both switchable in settings) → `completed_at` (an "after" photo is required).
- **Crews:** a work order has one `lead` task and optional `helper` tasks (`helper_ids` on assign). When the lead completes, active helper tasks are completed too. If the lead declines, the helpers are cancelled and the work order goes back to open.
- **Attendance selfie:** check-in can require a front-camera photo (`attendance.require_selfie`). It is queued offline and linked to the check-in by its op id.
- **Team board** (`GET /api/team-board`, `server/domain/team.js`): the live status of each technician (available, on the way, on site, working, late, on leave, unavailable, off shift), their current job and stage, their queue, and the unassigned work orders. A manager can mark a technician unavailable (`POST /api/technicians/:id/availability`); the scheduler respects it.

## AI assistance (optional)

`server/lib/ai.js` wraps the official Anthropic SDK and uses structured JSON output with server-side model fallback. AI output is always a suggestion, and only people with approve or assign rights see it.
- **Triage** (`POST /api/requests/:id/ai-triage`, or automatic on new requests when `ai.auto_triage` is on): summary, category, priority, skill, duration, cost range, crew size, likely causes, safety notes, materials and questions. It is used to pre-fill the approval form.
- **Smart schedule** (`POST /api/schedule/ai`): the model orders the open work orders by urgency and picks a preferred technician for each, with a reason. `computeSchedule` then applies these as a soft preference (`scheduler.weights.ai_preference`). Every hard rule (skill, shift, site window, availability) still applies, and a pick that breaks one is overruled and labelled as such.

## Scheduler

`server/domain/scheduler.js`. `computeSchedule()` is a pure function, and `loadScheduleInput()` builds its input from the database.

The scheduler uses these inputs:
- **Work orders:** priority, SLA due time, required skill, estimated duration, site, team.
- **Technicians:** skills with levels, team membership, shifts minus leave, attendance and existing tasks.
- **Sites:** working hours, or mall **access windows** when they exist (these replace the hours). A site with no rows is open at any time.
- **Travel time:** from the `travel_times` table, else the straight-line distance × 1.3 at `avg_speed_kmh`, else `default_travel_minutes`.

How attendance affects availability today:
- A technician who checked in starts from that site.
- One who hasn't checked in by shift start + grace is treated as absent for the day.
- One who has checked out is unavailable.

The algorithm is greedy and explainable:
1. Order work orders by priority, then SLA due time, then age.
2. Keep candidates with the skill (and team, unless `allow_cross_team`). For each one, find the earliest slot that fits all of these: shift availability, the site window, travel from the previous job's site, and the buffer.
3. Score each slot (lower is better), with weights from settings:
   `sla × minutes late + travel × travel minutes + start_hour × hours from now + load_hour × hours already planned − skill × (level − 1) + cross_team`.
4. Take the best option, add it to that technician's timeline and continue.

Output: for each work order, a **proposal** with technician, start/end, travel minutes, SLA risk (`on_track` / `at_risk` / `breach`), score breakdown, reasons and up to 3 alternatives. Work orders that could not be placed are listed with a reason: no site window, no skilled technician, no team technician, no capacity, or technicians unavailable. Reasons are i18n keys, so they display in the viewer's language. Nothing is saved until a planner selects proposals and applies them. Applying uses the normal `assign` path, so permissions, audit and notifications all apply.

## Internationalisation

- `shared/locales/*.json` is the only source of text for both the server (notifications, emails, WhatsApp parameters) and the client.
- The server stores **keys and parameters**, never translated text. Request and approval reasons are kept as the user typed them.
- RTL layout comes from `dir` on `<html>` and CSS logical properties.
- Dates are formatted with `Intl` using the `islamic-umalqura` calendar for Hijri, with Latin digits so they stay consistent across the three languages.
- `scripts/check-i18n.js` fails the build if the three files have different keys, a `t('…')` key is missing, or Arabic-script text is hardcoded in client code.
