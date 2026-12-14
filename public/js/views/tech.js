import { t, nm, fmtDate, fmtTime, fmtRelative } from '../i18n.js';
import { getCached, setCached } from '../api.js';
import { h, badge, field, modal, toast, empty, formObject, add, fill } from '../dom.js';
import { state } from '../state.js';
import { enqueueOp, enqueueUpload, compressImage, pendingItems, onQueueChange } from '../offline.js';
import { materialDialog } from './workorders.js';
import { askNotificationPermission } from '../app.js';

/*
 * Technician mobile UI. Every action is written to the offline queue first and the cached task
 * list is updated optimistically, so it works the same on a weak network or none.
 */
const TASKS = '/api/my/tasks';

function getPosition() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({});
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve({}), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
  });
}

/** Open the camera (or gallery) and resolve with one image file, or null if cancelled. */
function pickPhoto(facing = 'environment') {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: 'image/*', capture: facing, hidden: true });
    let done = false;
    const finish = (v) => { if (!done) { done = true; input.remove(); resolve(v); } };
    input.addEventListener('change', () => finish(input.files[0] || null));
    input.addEventListener('cancel', () => finish(null));
    document.body.append(input);
    input.click();
  });
}

/** Field stage of a task for the stepper: assigned → on the way → on site → working → done. */
const stageOf = (x) => (x.status === 'completed' ? 'done' : x.status === 'in_progress' ? 'working' : x.arrived_at ? 'on_site' : x.departed_at ? 'on_the_way' : 'assigned');
const STAGES = ['assigned', 'on_the_way', 'on_site', 'working', 'done'];

function patchCachedTask(taskId, patch) {
  const raw = localStorage.getItem(`mm.cache.${TASKS}`);
  if (!raw) return;
  const { data } = JSON.parse(raw);
  setCached(TASKS, data.map((x) => (x.id === taskId ? { ...x, ...patch } : x)).filter((x) => x.status !== 'declined'));
}

async function attendanceCard(rerender) {
  // Attendance state = server state + queued (not yet synced) check-ins/outs.
  const queued = (await pendingItems()).filter((i) => i.type === 'op' && i.kind.startsWith('attendance.'));
  let checkedIn = state.me.attendance?.checked_in;
  let lastAt = state.me.attendance?.last?.at;
  if (queued.length) { const q = queued[queued.length - 1]; checkedIn = q.kind === 'attendance.check_in'; lastAt = q.client_ts; }
  const act = async (kind) => {
    askNotificationPermission();
    // Check-in: a selfie on site (setting), GPS, then the queued op; the selfie follows the op in the queue.
    let selfie = null;
    if (kind === 'check_in' && state.settings['attendance.require_selfie']) {
      selfie = await pickPhoto('user');
      if (!selfie) { toast(t('tech.selfie_needed'), 'error'); return; }
    }
    const pos = await getPosition();
    const opId = await enqueueOp(`attendance.${kind}`, pos);
    if (selfie) await enqueueUpload({ entity_type: 'attendance', entity_id: opId, kind: 'selfie', blob: await compressImage(selfie, 1024), filename: 'selfie.jpg' });
    state.me.attendance = { ...(state.me.attendance || {}), checked_in: kind === 'check_in', last: { kind, at: new Date().toISOString() } };
    toast(t(kind === 'check_in' ? 'tech.checked_in' : 'tech.checked_out'), 'success');
    rerender();
  };
  return h('section.card.attendance',
    h('div', h('strong', t(checkedIn ? 'tech.on_duty' : 'tech.off_duty')), lastAt ? h('div.muted.small', fmtDate(lastAt)) : null),
    checkedIn
      ? h('button.btn.btn-lg', { onclick: () => act('check_out') }, '⏹ ', t('tech.check_out'))
      : h('button.btn.btn-primary.btn-lg', { onclick: () => act('check_in') }, state.settings['attendance.require_selfie'] ? '🤳 ' : '▶ ', t('tech.check_in')));
}

export async function techView(el, { rerender }) {
  const { data: tasks, stale, at } = await getCached(TASKS);
  add(el, 
    h('div.page-head', h('h1', t('nav.my_tasks'))),
    stale ? h('div.banner.warn', t('offline.showing_cached', { when: fmtRelative(new Date(at).toISOString()) })) : null,
    await attendanceCard(rerender),
    tasks.length ? h('div.task-list', tasks.map((x) => taskCard(x))) : empty(t('tech.no_tasks')));
  const off = onQueueChange(({ progressed }) => { if (progressed && location.hash === '#/tech') { off(); rerender(); } });
}

function taskCard(x) {
  return h('a.task-card', { href: `#/tech/${x.id}` },
    h('div.task-top', badge('priority', x.priority), h(`span.badge.field_stage-${stageOf(x)}`, t(`field_stage.${stageOf(x)}`)), x.role === 'helper' ? h('span.badge', t('team.helper')) : null),
    h('div.task-title', x.title),
    h('div.task-meta', '📍 ', nm(x.branch_name), x.location_name?.ar ? ` · ${nm(x.location_name)}` : ''),
    x.asset_name ? h('div.task-meta', '🏷️ ', x.asset_name) : null,
    h('div.task-meta', '🕒 ', x.planned_start ? `${fmtDate(x.planned_start, { time: false, calendar: 'gregory' })} ${fmtTime(x.planned_start)}` : t('tech.unscheduled'),
      x.sla_due_at ? h('span.muted', ` · ${t('fields.sla_due_at')}: ${fmtRelative(x.sla_due_at)}`) : null));
}

export async function techTaskView(el, { params: [id], rerender }) {
  const taskId = Number(id);
  const { data: tasks } = await getCached(TASKS);
  const x = tasks.find((k) => k.id === taskId);
  if (!x) { add(el, empty(t('tech.task_gone')), h('a.btn', { href: '#/tech' }, t('common.back'))); return; }

  const queued = (await pendingItems()).filter((i) => (i.payload?.task_id === taskId) || (i.type === 'upload' && i.entity_type === 'task' && Number(i.entity_id) === taskId));
  const photoCount = x.photo_count + queued.filter((i) => i.type === 'upload').length;

  const doOp = async (kind, payload, patchLocal, msg) => {
    await enqueueOp(kind, { task_id: taskId, ...payload });
    patchCachedTask(taskId, patchLocal);
    toast(t(msg), 'success');
    rerender();
  };

  const photoInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', multiple: true, hidden: true, onchange: async () => {
    for (const f of photoInput.files) {
      await enqueueUpload({ entity_type: 'task', entity_id: taskId, kind: x.status === 'in_progress' ? 'after' : 'before', blob: await compressImage(f), filename: f.name });
    }
    toast(t('offline.queued_upload', { n: photoInput.files.length }), 'success');
    rerender();
  } });

  const isLead = x.role !== 'helper';
  const stage = stageOf(x);
  const nowIso = () => new Date().toISOString();
  const buttons = [];
  if (x.status === 'assigned') {
    buttons.push(h('button.btn.btn-lg', { onclick: () => doOp('task.accept', {}, { status: 'accepted', accepted_at: nowIso() }, 'tech.accepted') }, '✓ ', t('tech.accept')));
  }
  if (stage === 'assigned') {
    buttons.push(h('button.btn.btn-primary.btn-lg', { onclick: () => doOp('task.depart', {}, { status: 'accepted', departed_at: nowIso() }, 'tech.departed') }, '🚗 ', t('tech.on_my_way')));
  }
  if (stage === 'on_the_way') {
    buttons.push(h('button.btn.btn-primary.btn-lg', { onclick: async () => {
      const pos = await getPosition();
      await doOp('task.arrive', pos, { status: 'accepted', arrived_at: nowIso() }, 'tech.arrived');
    } }, '📍 ', t('tech.arrived_btn')));
  }
  if (stage === 'on_site' || (stage === 'assigned' && x.status === 'accepted')) {
    buttons.push(h('button.btn.btn-lg' + (stage === 'on_site' ? '.btn-primary' : ''), { onclick: () => startDialog(x, isLead).then((ok) => ok && rerender()) }, '🔧 ', t('tech.start')));
  }
  if (['assigned', 'accepted'].includes(x.status)) {
    buttons.push(h('button.btn.btn-lg', { onclick: () => declineDialog(taskId).then((ok) => ok && (location.hash = '#/tech')) }, t('tech.decline')));
  }
  if (x.status === 'in_progress') {
    buttons.push(h('button.btn.btn-primary.btn-lg', { onclick: () => completeDialog(x, isLead).then((ok) => ok && rerender()) }, '✔ ', t('tech.complete')));
  }
  if (['accepted', 'in_progress'].includes(x.status)) {
    buttons.push(h('button.btn.btn-lg', { onclick: () => materialDialog(x.work_order_id, { taskId, onSubmit: async (body) => { await enqueueOp('material.add', { work_order_id: x.work_order_id, ...body }); toast(t('offline.queued'), 'success'); } }) }, '+ ', t('wo.add_material')));
  }
  if (['assigned', 'accepted', 'in_progress'].includes(x.status)) {
    buttons.push(h('button.btn.btn-lg', { onclick: () => photoInput.click() }, '📷 ', t('common.add_photo'), photoCount ? ` (${photoCount})` : ''));
  }

  const progress = x.status === 'in_progress' ? h('form.card.progress-form', { onsubmit: async (e) => {
    e.preventDefault();
    const o = formObject(e.target);
    await doOp('task.progress', { progress_pct: Number(o.progress_pct), notes: o.notes || null }, { progress_pct: Number(o.progress_pct), notes: o.notes }, 'offline.queued');
  } },
  field(t('fields.progress_pct'), h('input', { type: 'range', name: 'progress_pct', min: 0, max: 100, step: 10, value: x.progress_pct })),
  field(t('fields.notes'), h('textarea', { name: 'notes', rows: 2, value: x.notes || '' })),
  h('button.btn', { type: 'submit' }, t('tech.save_progress'))) : null;

  const mapLink = x.lat ? h('a.btn', { href: `https://maps.google.com/?q=${x.lat},${x.lng}`, target: '_blank', rel: 'noopener' }, '🧭 ', t('tech.navigate')) : null;

  add(el, 
    h('a.back', { href: '#/tech' }, '‹ ', t('common.back')),
    h('div.page-head', h('div', h('h1', x.title), h('p.muted', { dir: 'ltr' }, x.number)), h('div.head-badges', badge('priority', x.priority), badge('task_status', x.status))),
    queued.length ? h('div.banner.info', t('offline.task_pending', { n: queued.length })) : null,
    h('ol.stepper.field-stepper', STAGES.map((st, i) => h('li', { class: i < STAGES.indexOf(stage) ? 'done' : i === STAGES.indexOf(stage) ? 'current' : '' }, t(`field_stage.${st}`)))),
    x.crew?.length ? h('p.small', '👥 ', t('tech.crew'), ': ', x.crew.map((c) => `${c.full_name}${c.role === 'lead' ? ` (${t('team.lead')})` : ''}`).join(' · '),
      !isLead ? h('span.badge', ` ${t('team.helper')}`) : null) : null,
    x.diagnosis ? h('section.card', h('h4', t('fields.diagnosis')), h('p.prewrap', x.diagnosis)) : null,
    h('section.card',
      h('p', '📍 ', nm(x.branch_name), x.location_name?.ar ? ` · ${nm(x.location_name)}` : ''),
      x.asset_name ? h('p', '🏷️ ', `${x.asset_code} · ${x.asset_name}`) : null,
      h('p', '🕒 ', x.planned_start ? `${fmtDate(x.planned_start)} – ${fmtTime(x.planned_end)}` : t('tech.unscheduled')),
      x.sla_due_at ? h('p', '⏱ ', `${t('fields.sla_due_at')}: ${fmtDate(x.sla_due_at)}`) : null,
      h('p.prewrap', x.description), mapLink),
    h('div.tech-actions', buttons, photoInput),
    progress);
}

function declineDialog(taskId) {
  return modal({
    title: t('tech.decline'),
    body: field(t('fields.reason'), h('textarea', { name: 'reason', rows: 3, required: true })),
    actions: [{ label: t('tech.decline'), primary: true, danger: true, onClick: async (form) => {
      await enqueueOp('task.decline', { task_id: taskId, reason: formObject(form).reason });
      patchCachedTask(taskId, { status: 'declined' });
      toast(t('offline.queued'), 'success');
    } }],
  });
}

/** Photo picker inside a dialog: camera button + thumbnails; returns a getter for the chosen files. */
function photoField(label, required) {
  const files = [];
  const thumbs = h('div.thumbs');
  const btn = h('button.btn', { type: 'button', onclick: async () => {
    const f = await pickPhoto('environment');
    if (!f) return;
    files.push(f);
    thumbs.append(h('img', { src: URL.createObjectURL(f), alt: '' }));
    btn.textContent = `📷 ${t('common.add_photo')} (${files.length})`;
  } }, '📷 ', t('common.add_photo'));
  const el = h('div.field', h('label', label, required ? h('span.req', ' *') : null), btn, thumbs);
  return { el, files };
}

async function queuePhotos(taskId, files, kind) {
  for (const f of files) await enqueueUpload({ entity_type: 'task', entity_id: taskId, kind, blob: await compressImage(f), filename: f.name || `${kind}.jpg` });
}

/** Start work on site: document the problem (what was found + "before" photo) for the lead technician. */
function startDialog(x, isLead) {
  const needDiag = isLead && state.settings['field.require_diagnosis'];
  const needPhoto = isLead && state.settings['field.require_before_photo'] && !x.before_count;
  const photos = photoField(t('tech.before_photo'), needPhoto);
  return modal({
    title: t('tech.start'),
    body: h('div',
      h('p.muted.small', t(isLead ? 'tech.start_hint' : 'tech.start_hint_helper')),
      field(t('fields.diagnosis'), h('textarea', { name: 'diagnosis', rows: 3, required: needDiag, placeholder: t('tech.diagnosis_placeholder') })),
      photos.el),
    actions: [{ label: t('tech.start'), primary: true, onClick: async (form) => {
      if (needPhoto && !photos.files.length) { toast(t('errors.before_photo_required'), 'error'); return false; }
      await queuePhotos(x.id, photos.files, 'before');
      const diagnosis = formObject(form).diagnosis || null;
      await enqueueOp('task.start', { task_id: x.id, diagnosis });
      patchCachedTask(x.id, { status: 'in_progress', started_at: new Date().toISOString(), arrived_at: x.arrived_at || new Date().toISOString(), diagnosis, before_count: (x.before_count || 0) + photos.files.length });
      toast(t('tech.started'), 'success');
    } }],
  });
}

/** Finish: "after" photo (lead) and what was done. */
function completeDialog(x, isLead) {
  const needPhoto = isLead && state.settings['completion.require_photo'] && !x.after_count;
  const photos = photoField(t('tech.after_photo'), needPhoto);
  return modal({
    title: t('tech.complete'),
    body: h('div',
      field(t('wo.completion_notes'), h('textarea', { name: 'notes', rows: 4, required: true })),
      photos.el),
    actions: [{ label: t('tech.complete'), primary: true, onClick: async (form) => {
      if (needPhoto && !photos.files.length) { toast(t('errors.photo_required'), 'error'); return false; }
      await queuePhotos(x.id, photos.files, 'after');
      await enqueueOp('task.complete', { task_id: x.id, notes: formObject(form).notes });
      patchCachedTask(x.id, { status: 'completed', progress_pct: 100 });
      toast(t('tech.completed'), 'success');
    } }],
  });
}
