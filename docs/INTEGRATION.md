# Integration contracts

The Maintenance module shares **master data** with the rest of the platform and exchanges **events** with the Project Management module and with procurement. It does not manage projects. A request or work order can only *reference* a project (`project_ref`), and assets handed over by a project join the maintenance asset register.

All messages use one shared secret (`INTEGRATION_SECRET`).

## Inbound: `POST /api/integration/inbound`

- **Headers:** `Content-Type: application/json` and `X-Signature: sha256=<hex HMAC-SHA256 of the raw body>`.
- **Idempotent** on `event_id`: sending the same event again returns `{"status":"duplicate"}` and changes nothing.
- **References:** records are matched by their master-data `ref`, stored as `external_ref`. Parent records must already exist; an unknown `company_ref`/`branch_ref`/`location_ref` gives `400 errors.unknown_reference`.
- **Audit:** every applied event is written to the audit log as `integration.<type>`.

```json
{ "event_id": "c0a8…", "type": "masterdata.branch.upserted", "occurred_at": "2026-12-14T08:00:00Z",
  "data": { "ref": "BR-0042", "company_ref": "MHG", "code": "AVENUES", "name_ar": "…", "name_en": "Avenues Mall",
            "type": "mall", "city": "Jeddah", "lat": 21.61, "lng": 39.15 } }
```

| Type | `data` fields |
|---|---|
| `masterdata.company.upserted` | `ref`, `code`, `name_ar`, `name_en`, `name_ur?`, `active?` |
| `masterdata.branch.upserted` | `ref`, `company_ref`, `code`, `name_ar`, `name_en`, `name_ur?`, `type` (shop, mall, factory, office, warehouse, showroom), `city?`, `lat?`, `lng?`, `active?` |
| `masterdata.location.upserted` | `ref`, `branch_ref`, `code`, `name_ar`, `name_en`, `name_ur?`, `kind?` |
| `masterdata.asset.upserted` | `ref`, `branch_ref`, `location_ref?`, `type_code`, `code`, `name`, `manufacturer?`, `model?`, `serial_no?`, `install_date?`, `warranty_until?`, `status?` |
| `masterdata.supplier.upserted` | `ref`, `code`, `name_ar`, `name_en`, `vat_number?`, `cr_number?`, `phone?`, `email?`, `categories?` |
| `projects.project.upserted` | `ref`, `name`, `status?`. Fills the "related project" picker. |
| `projects.asset.handed_over` | Asset fields as above + `project_ref`, `project_name?`. Registers the asset and links it to the project, then emits `maintenance.asset.registered`. |

Signing example:

```bash
BODY='{"event_id":"e-1","type":"projects.project.upserted","data":{"ref":"PRJ-2027-004","name":"Tahlia showroom fit-out"}}'
SIG="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$INTEGRATION_SECRET" -hex | sed 's/^.* //')"
curl -s -X POST localhost:3000/api/integration/inbound -H 'Content-Type: application/json' -H "X-Signature: $SIG" -d "$BODY"
```

## Outbound events

Each event is written to `outbox_events` **in the same transaction** as the change that caused it, so no event is lost or sent for a rolled-back change. Consumers can receive events in two ways:

- **Pull:** `GET /api/integration/events?after=<last id>&limit=100` (maximum 500) with header `X-Integration-Key: <INTEGRATION_SECRET>`, or as a user with the `integration.view` permission. Events come in `id` order. Store the last `id` you processed.
- **Push** (optional): if `INTEGRATION_OUTBOUND_URL` is set, each event is POSTed there with `X-Signature` (same scheme as inbound) and `X-Event-Id`. Delivery is at least once and in order: after a failure the publisher stops and retries with backoff (up to 1 hour). De-duplicate on `event_id`.

Envelope:

```json
{ "id": 42, "event_id": "uuid", "type": "maintenance.work_order.closed", "source": "maintenance",
  "aggregate": { "type": "work_order", "id": "3" }, "occurred_at": "2026-12-14T09:12:00.000Z",
  "data": { "id": 3, "number": "WO-2026-000003", "asset_id": 9, "actual_cost": 1840.5,
            "approved_budget": 2000, "rating": 5, "closed_at": "…", "sla_met": true } }
```

Amounts are SAR before VAT.

| Type | `data` |
|---|---|
| `maintenance.request.created` | `id, number, branch_id, asset_id, location_id, category, priority, project_ref, sla_due_at` |
| `maintenance.request.approved` | `id, number, step, status, estimated_cost` (one per approval step) |
| `maintenance.request.rejected` | `id, number, step, reason` |
| `maintenance.request.cancelled` | `id, number` |
| `maintenance.work_order.created` | `id, number, request_id, branch_id, asset_id, priority, approved_budget, sla_due_at, project_ref` |
| `maintenance.work_order.scheduled` | `id, number, technician_id, helper_ids, planned_start, planned_end` |
| `maintenance.work_order.started` | `id, number, started_at` |
| `maintenance.work_order.completed` | `id, number, completed_at` |
| `maintenance.work_order.reopened` | `id, number, reason` (completion rejected or disputed by the requester) |
| `maintenance.work_order.closed` | `id, number, asset_id, actual_cost, approved_budget, rating, closed_at, sla_met` |
| `maintenance.work_order.cancelled` | `id, number, reason` |
| `maintenance.cost.overrun_requested` | `id, number, approved_budget, actual_cost` |
| `maintenance.cost.overrun_decided` | `id, number, decision (approved/rejected), approved_budget, actual_cost` |
| `maintenance.asset.upserted` | the asset row (local edits) |
| `maintenance.asset.registered` | `id, ref, project_ref` (after `projects.asset.handed_over`) |
| `maintenance.supplier.upserted` | the supplier row (local edits; procurement shares the supplier list) |
| `maintenance.quotation.received` | `id, number, supplier_id, work_order_id, request_id, total` |
| `maintenance.quotation.selected` | `id, number, supplier_id, work_order_id, total` |
| `maintenance.material_order.requested` | `id, number, supplier_id, work_order_id, total` |

The Project Management module typically subscribes to the following:
- `work_order.*` events where `project_ref` is set, for defects on delivered projects;
- `cost.overrun_*`, because the Projects Manager approves overruns;
- `asset.registered`.

## WhatsApp templates

Messages go through the WhatsApp Business Cloud API as **template** messages, which are required for business-initiated chats. Create each template in Meta Business Manager as `mm_<name>` (the prefix is configurable) in the languages `ar`, `en` and `ur`. The body variables `{{1}}…{{n}}` are filled in this order:

| Template | Variables |
|---|---|
| `request_submitted` | number, branch, title |
| `request_pending_finance` | number, amount |
| `request_pending_pm` | number, amount |
| `request_approved` | number |
| `request_rejected` | number, reason |
| `work_order_created` | number, branch |
| `task_assigned` | number, branch, start (Riyadh time) |
| `tech_on_the_way` | number, technician |
| `task_declined` | number, technician, reason |
| `task_completed` | number, technician |
| `completion_approved` | number |
| `completion_rejected` | number, reason |
| `work_order_closed` | number, score |
| `work_order_reopened` | number, reason |
| `overrun_pending` | number, amount, budget |
| `overrun_decided` | number, decision |

The suggested wording for each template is the `notify.<template>.body` text in `shared/locales/*.json`. In-app and email notifications use that same text.
