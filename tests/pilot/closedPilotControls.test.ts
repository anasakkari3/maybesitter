import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPilotTrustAction,
  buildWhatMaybeSitterKnows,
  createPilotAuditEvent,
  createPilotTrustState,
  createPilotTrustIncident,
  decidePilotExposure,
  icsConsentOf,
  requirePilotParticipantId,
  requirePilotTrustState,
} from '../../lib/pilot/closedPilotControls.ts';
import {
  appendAudit,
  appendIncident,
  applyTrustAction,
  getOrCreateTrust,
  listAuditEvents,
  listIncidents,
} from '../../lib/pilot/pilotTrustStore.ts';
import { createMemoryStorage } from '../../lib/storage/memoryAdapter.ts';
import { resetStorageForTests, setStorageForTests } from '../../lib/storage/index.ts';

const AT = '2026-09-14T09:00:00.000Z';

/**
 * The 25–40 participant allowlist this file used to open with is gone
 * (UC-1.0e, #144), along with its parser: anyone who signs in with Firebase
 * is a user, and admission is a Google signature rather than a roster. What
 * the exposure decision still turns on — trust, consent and the operator's
 * runtime controls — is unchanged, and is what the rest of this file covers.
 */
test('closed pilot: a participant id may now be a Firebase uid, not only a minted one', () => {
  // The pattern was lowercase-only, so it rejected every real account.
  const uid = 'Ab3XyZ90QwErTyUiOpAsDfGhJkL1';
  assert.equal(requirePilotParticipantId(uid), uid);
  // Still a path check: what breaks a document path is still refused.
  assert.throws(() => requirePilotParticipantId('person@example.com'), /userId/);
  assert.throws(() => requirePilotParticipantId('a/b'), /userId/);
  assert.throws(() => requirePilotParticipantId(''), /userId/);
});

test('closed pilot: exposure requires runtime controls and explicit consent', () => {
  const initial = createPilotTrustState('pilot-1', AT);
  const base = { trust: initial, featureEnabled: true, killSwitchActive: false };
  assert.equal(decidePilotExposure(base).reason, 'consent_required');
  const consented = applyPilotTrustAction(initial, { type: 'grant_recommendation_consent', at: AT });
  assert.deepEqual(decidePilotExposure({ ...base, trust: consented }), { allowed: true, reason: 'authorized' });
  // No input produces `not_allowlisted` any more: the membership branch that
  // did is gone with the roster it consulted.
  assert.notEqual(decidePilotExposure({ ...base, trust: consented }).reason, 'not_allowlisted');
  assert.equal(decidePilotExposure({ ...base, trust: consented, killSwitchActive: true }).reason, 'kill_switch_active');
});

// This used to assert the opposite: `set_calendar_consent` threw «calendar
// consent is available only after first value», a closed-pilot rule from
// 2026-08-01 about when the product may *ask*. Every `set_calendar_consent`
// that reaches this function is somebody tapping a switch or «اسمح بالوصول
// للتقويم» themselves, so the rule refused the person, not the product: a new
// account could not connect its calendar from Settings (UAT round 3, N9). An
// explicit grant is consent whatever the account has or has not done yet.
test('calendar consent: an explicit grant is accepted before the first value (UAT round 3, N9)', () => {
  const initial = createPilotTrustState('pilot-1', AT);
  assert.equal(initial.firstValueAt, null);
  const granted = applyPilotTrustAction(initial, { type: 'set_calendar_consent', granted: true, at: AT });
  assert.equal(granted.calendarConsent, true);
  assert.equal(granted.firstValueAt, null, 'granting calendar consent must not invent a first value');
  const valued = applyPilotTrustAction(initial, { type: 'record_first_value', at: AT });
  assert.equal(applyPilotTrustAction(valued, { type: 'set_calendar_consent', granted: true, at: AT }).calendarConsent, true);
});

test('calendar consent: the ordering rules still hold without the first-value gate', () => {
  const initial = createPilotTrustState('pilot-1', AT);
  const later = new Date(Date.parse(AT) + 60_000).toISOString();
  const earlier = new Date(Date.parse(AT) - 60_000).toISOString();
  const revoked = applyPilotTrustAction(initial, { type: 'revoke', at: later });
  // A delayed grant can never undo a later revoke.
  assert.throws(() => applyPilotTrustAction(revoked, { type: 'set_calendar_consent', granted: true, at: later }), /can only be deleted/);
  // A grant stamped before the record's last write is refused as backdated.
  const moved = applyPilotTrustAction(initial, { type: 'set_quiet_mode', enabled: false, at: later });
  assert.throws(() => applyPilotTrustAction(moved, { type: 'set_calendar_consent', granted: true, at: earlier }), /cannot be backdated/);
  // Turning it off stays available and ordered.
  const on = applyPilotTrustAction(initial, { type: 'set_calendar_consent', granted: true, at: AT });
  assert.equal(applyPilotTrustAction(on, { type: 'set_calendar_consent', granted: false, at: later }).calendarConsent, false);
  const deleted = applyPilotTrustAction(on, { type: 'delete', at: later });
  assert.throws(() => applyPilotTrustAction(deleted, { type: 'set_calendar_consent', granted: true, at: later }), /deleted pilot state/);
});

test('closed pilot: recording a first value again is a no-op, including from a clock that is behind', () => {
  // Two instances both read `firstValueAt: null` and both record it. The loser
  // arrives with the earlier timestamp, and rejecting it as backdated threw out
  // of a confirm whose commitment was already saved (#153).
  const initial = createPilotTrustState('pilot-1', AT);
  const valued = applyPilotTrustAction(initial, { type: 'record_first_value', at: AT });
  const earlier = new Date(Date.parse(AT) - 5_000).toISOString();

  const again = applyPilotTrustAction(valued, { type: 'record_first_value', at: earlier });

  assert.deepEqual(again, valued, 'a repeated first value changed the record');
  assert.equal(again.firstValueAt, AT, 'the first value moved to the later, losing write');
});

test('closed pilot: the backdating rule still holds for actions that change something', () => {
  // The no-op above must not become a way to write history. An older action
  // that would change the record is still refused, which is what stops a
  // delayed grant from undoing a later revoke.
  const later = new Date(Date.parse(AT) + 5_000).toISOString();
  const moved = applyPilotTrustAction(createPilotTrustState('pilot-1', AT), { type: 'set_quiet_mode', enabled: true, at: later });

  assert.throws(() => applyPilotTrustAction(moved, { type: 'grant_recommendation_consent', at: AT }), /cannot be backdated/);
  assert.throws(() => applyPilotTrustAction(moved, { type: 'record_first_value', at: AT }), /cannot be backdated/);
});

test('closed pilot: quiet mode stops exposure without deleting canonical data', () => {
  const consented = applyPilotTrustAction(createPilotTrustState('pilot-1', AT), { type: 'grant_recommendation_consent', at: AT });
  const quiet = applyPilotTrustAction(consented, { type: 'set_quiet_mode', enabled: true, at: AT });
  assert.equal(decidePilotExposure({ trust: quiet, featureEnabled: true, killSwitchActive: false }).reason, 'quiet_mode');
  assert.equal(quiet.deletedAt, null);
  assert.equal(quiet.recommendationConsent, true);
});

test('closed pilot: revocation removes consents and only deletion may follow', () => {
  const initial = createPilotTrustState('pilot-1', AT);
  const revoked = applyPilotTrustAction(initial, { type: 'revoke', at: AT });
  assert.equal(revoked.recommendationConsent, false);
  assert.equal(revoked.analyticsConsent, false);
  assert.equal(revoked.calendarConsent, false);
  assert.throws(() => applyPilotTrustAction(revoked, { type: 'set_quiet_mode', enabled: false, at: AT }), /only be deleted/);
  assert.ok(applyPilotTrustAction(revoked, { type: 'delete', at: AT }).deletedAt);
});

test('closed pilot: what-knows view exposes explicit state and denies sensitive capabilities', () => {
  const view = buildWhatMaybeSitterKnows({ trust: createPilotTrustState('pilot-1', AT), confirmedCommitmentCount: 3 });
  assert.equal(view.confirmedCommitmentCount, 3);
  assert.equal(view.privateMessageIngestion, false);
  assert.equal(view.sensitiveInference, false);
  assert.equal(view.medicalProfile, false);
  assert.doesNotMatch(JSON.stringify(view), /name|email|phone|diagnosis/i);
});

test('closed pilot: audit events accept safe codes and reject raw-text-like reasons', () => {
  assert.equal(createPilotAuditEvent({ version: 'v1', eventType: 'exposure_checked', participantId: 'pilot-1', occurredAt: AT, outcome: 'blocked', reasonCode: 'quiet_mode' }).reasonCode, 'quiet_mode');
  assert.throws(() => createPilotAuditEvent({ version: 'v1', eventType: 'exposure_checked', participantId: 'pilot-1', occurredAt: AT, outcome: 'blocked', reasonCode: 'user said private words' }), /safe code/);
});

test('closed pilot: audit and incident builders discard unknown raw fields', () => {
  const audit = createPilotAuditEvent({
    version: 'v1', eventType: 'support_reported', participantId: 'pilot-1', occurredAt: AT,
    outcome: 'recorded', reasonCode: 'privacy', rawText: 'private words',
  } as Parameters<typeof createPilotAuditEvent>[0] & { rawText: string });
  assert.equal('rawText' in audit, false);

  const incident = createPilotTrustIncident({
    version: 'v1', incidentId: 'incident-1', participantId: 'pilot-1', occurredAt: AT,
    surface: 'recommendation', category: 'privacy', severity: 'medium', status: 'open',
    ownerId: 'pilot_owner', containmentCode: 'reported_for_review', resolutionCode: null,
    notes: 'private words',
  } as Parameters<typeof createPilotTrustIncident>[0] & { notes: string });
  assert.equal('notes' in incident, false);
  assert.throws(() => createPilotTrustIncident({ ...incident, surface: 'messages' as typeof incident.surface }), /surface/);
});

/**
 * Was "…persist atomically in a private file", against `new PilotTrustStore(file)`.
 *
 * The file is gone (UC-1.0b, #141): trust, audit and incidents live in
 * storage. The invariants it protected are kept and re-pointed — a write is
 * durable and readable back by a reader that holds no in-memory copy, and
 * nothing raw is stored. The 0600 file-mode assertion has no successor,
 * because there is no file; access is `firestore.rules`, covered by
 * `tests/storage/firestoreRules.emulator.test.ts`.
 */
test('closed pilot: trust state, audit, and incidents persist and read back with no cached copy', async () => {
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  try {
    await applyTrustAction('pilot-1', { type: 'grant_recommendation_consent', at: AT });
    await appendAudit(createPilotAuditEvent({ version: 'v1', eventType: 'consent_changed', participantId: 'pilot-1', occurredAt: AT, outcome: 'recorded', reasonCode: 'grant_recommendation_consent' }));
    await appendIncident(createPilotTrustIncident({
      version: 'v1', incidentId: 'incident-1', participantId: 'pilot-1', occurredAt: AT,
      surface: 'recommendation', category: 'reliability', severity: 'medium', status: 'open',
      ownerId: 'pilot_owner', containmentCode: 'reported_for_review', resolutionCode: null,
    }));

    assert.equal((await getOrCreateTrust('pilot-1', AT)).recommendationConsent, true);
    assert.equal((await listAuditEvents('pilot-1')).length, 1);
    assert.equal((await listIncidents()).length, 1);
    const everything = await Promise.all(
      storage.pathsForTests().map(async (path) => JSON.stringify(await storage.get(path))),
    );
    assert.doesNotMatch(everything.join('\n'), /private words/);
  } finally {
    resetStorageForTests();
  }
});

// «رجّع حسابي» (QA v3): the action that undoes the old «وقّف» lock.
test('resume: clears a revoke with everything still off, is a no-op when not revoked, and never undoes a delete', () => {
  const initial = createPilotTrustState('pilot-1', AT);
  const later = new Date(Date.parse(AT) + 60_000).toISOString();
  const after = new Date(Date.parse(AT) + 120_000).toISOString();
  const granted = applyPilotTrustAction(initial, { type: 'set_recommendation_consent', granted: true, at: AT });
  const revoked = applyPilotTrustAction(granted, { type: 'revoke', at: later });
  const resumed = applyPilotTrustAction(revoked, { type: 'resume', at: after });
  assert.equal(resumed.revokedAt, null);
  assert.equal(resumed.deletedAt, null);
  assert.deepEqual(
    [resumed.recommendationConsent, resumed.analyticsConsent, resumed.calendarConsent, resumed.quietMode],
    [false, false, false, false],
  );
  // A second resume racing the first changes nothing — not even the stamp.
  const quiet = applyPilotTrustAction(initial, { type: 'set_quiet_mode', enabled: true, at: later });
  assert.equal(applyPilotTrustAction(quiet, { type: 'resume', at: after }), quiet);
  // Deleted is not revoked.
  const deleted = applyPilotTrustAction(revoked, { type: 'delete', at: after });
  assert.throws(() => applyPilotTrustAction(deleted, { type: 'resume', at: after }), /deleted pilot state/);
});

// Owner decision 2026-12-08: «رجّع حسابي» brings quiet mode back to what it was.
test('resume: restores the quiet mode the account had before the old stop', () => {
  const initial = createPilotTrustState('pilot-1', AT);
  const later = new Date(Date.parse(AT) + 60_000).toISOString();
  const after = new Date(Date.parse(AT) + 120_000).toISOString();
  const revoked = applyPilotTrustAction(initial, { type: 'revoke', at: later });
  assert.equal(revoked.quietMode, true, 'the old stop forced quiet mode on');
  assert.equal(applyPilotTrustAction(revoked, { type: 'resume', at: after, quietMode: true }).quietMode, true);
  assert.equal(applyPilotTrustAction(revoked, { type: 'resume', at: after, quietMode: false }).quietMode, false);
  // Unknown is off, as before: the reminders of the person's own commitments come back.
  assert.equal(applyPilotTrustAction(revoked, { type: 'resume', at: after }).quietMode, false);
});

// Owner decision 2026-12-08 (V3-F19-04): the phone calendar and the shared
// calendar links are two switches.
test('links consent: its own switch, following the calendar answer until it is set', () => {
  const initial = createPilotTrustState('pilot-1', AT);
  assert.equal(icsConsentOf(initial), false);
  const t1 = new Date(Date.parse(AT) + 60_000).toISOString();
  const t2 = new Date(Date.parse(AT) + 120_000).toISOString();
  const t3 = new Date(Date.parse(AT) + 180_000).toISOString();
  // A record from before the split: one switch answered both.
  const legacy = { ...applyPilotTrustAction(initial, { type: 'set_calendar_consent', granted: true, at: t1 }) } as Record<string, unknown>;
  delete legacy.icsConsent;
  assert.equal(icsConsentOf(legacy as never), true);
  assert.equal(icsConsentOf(requirePilotTrustState(legacy)), true, 'the reader keeps the old answer');
  // Review of #900: an installed app knows one calendar switch and sends only
  // `set_calendar_consent`. Unanswered links follow it, both ways.
  const oldOff = applyPilotTrustAction(legacy as never, { type: 'set_calendar_consent', granted: false, at: t2 });
  assert.equal(oldOff.calendarConsent, false);
  assert.equal(oldOff.icsConsent, undefined, 'the calendar switch writes nothing for the links');
  assert.equal(icsConsentOf(oldOff), false, 'an old app turning "Calendar" off stops the links too');
  const oldOn = applyPilotTrustAction(oldOff, { type: 'set_calendar_consent', granted: true, at: t3 });
  assert.equal(icsConsentOf(oldOn), true, 'and turning it back on brings them back');
  // The two-switch app pins the links, and its phone switch (`keepLinks`) leaves them.
  const t4 = new Date(Date.parse(AT) + 240_000).toISOString();
  const t5 = new Date(Date.parse(AT) + 300_000).toISOString();
  const pinned = applyPilotTrustAction(
    applyPilotTrustAction(oldOn, { type: 'set_ics_consent', granted: true, at: t4 }),
    { type: 'set_calendar_consent', granted: false, at: t5, keepLinks: true },
  );
  assert.deepEqual([pinned.calendarConsent, icsConsentOf(pinned)], [false, true]);
  // Or in the same write, with `keepLinks`: the links' answer as it stands.
  const kept = applyPilotTrustAction(oldOn, { type: 'set_calendar_consent', granted: false, at: t4, keepLinks: true });
  assert.deepEqual([kept.calendarConsent, kept.icsConsent], [false, true]);
  const keptOff = applyPilotTrustAction(oldOff, { type: 'set_calendar_consent', granted: true, at: t3, keepLinks: true });
  assert.deepEqual([keptOff.calendarConsent, keptOff.icsConsent], [true, false], 'keepLinks keeps an off answer off too');
  // Turning the links off keeps the phone answer.
  const t6 = new Date(Date.parse(AT) + 360_000).toISOString();
  const t7 = new Date(Date.parse(AT) + 420_000).toISOString();
  const linksOff = applyPilotTrustAction(
    applyPilotTrustAction(pinned, { type: 'set_calendar_consent', granted: true, at: t6 }),
    { type: 'set_ics_consent', granted: false, at: t7 },
  );
  assert.deepEqual([linksOff.calendarConsent, icsConsentOf(linksOff)], [true, false]);
  assert.equal(requirePilotTrustState(JSON.parse(JSON.stringify(linksOff))).icsConsent, false);
  // A disconnect clears the links' answer back to following, written as null
  // (a missing key would survive Firestore's nested merge), so an old app can
  // turn them on again with its one switch.
  const t8 = new Date(Date.parse(AT) + 480_000).toISOString();
  const t9 = new Date(Date.parse(AT) + 540_000).toISOString();
  const cleared = applyPilotTrustAction(
    applyPilotTrustAction(linksOff, { type: 'set_calendar_consent', granted: false, at: t8 }),
    { type: 'clear_ics_consent', at: t8 },
  );
  assert.equal(cleared.icsConsent, null);
  assert.equal(requirePilotTrustState(JSON.parse(JSON.stringify(cleared))).icsConsent, null, 'the reader keeps the null');
  assert.equal(icsConsentOf(cleared), false);
  assert.equal(icsConsentOf(applyPilotTrustAction(cleared, { type: 'set_calendar_consent', granted: true, at: t9 })), true);
  // A stop, a resume and a delete clear it the same way.
  const later = new Date(Date.parse(AT) + 600_000).toISOString();
  const stopped = applyPilotTrustAction(pinned, { type: 'revoke', at: later });
  assert.equal(stopped.icsConsent, null);
  assert.equal(applyPilotTrustAction(stopped, { type: 'resume', at: later }).icsConsent, null);
  assert.equal(applyPilotTrustAction(pinned, { type: 'delete', at: later }).icsConsent, null);
});

// Delta review of #900: two devices. The new app pinned the links on; the
// old app on the other phone has one calendar switch, and turning it off
// must stop the links too. Turning it on never brings back links the person
// turned off.
test('links consent: an old app turning "Calendar" off stops links the new app pinned on, and never revives links turned off', () => {
  const at = (minutes: number) => new Date(Date.parse(AT) + minutes * 60_000).toISOString();
  const on = applyPilotTrustAction(createPilotTrustState('pilot-1', AT), { type: 'set_calendar_consent', granted: true, at: at(1) });

  const pinnedOn = applyPilotTrustAction(on, { type: 'set_ics_consent', granted: true, at: at(2) });
  const oldOff = applyPilotTrustAction(pinnedOn, { type: 'set_calendar_consent', granted: false, at: at(3) });
  assert.equal(oldOff.icsConsent, null, 'an old app turning "Calendar" off left the pinned links answer in place');
  assert.equal(icsConsentOf(oldOff), false, 'the links kept running after an old app turned "Calendar" off');
  assert.equal(requirePilotTrustState(JSON.parse(JSON.stringify(oldOff))).icsConsent, null);
  // Its own switch on again: the links follow it, as that app means.
  assert.equal(icsConsentOf(applyPilotTrustAction(oldOff, { type: 'set_calendar_consent', granted: true, at: at(4) })), true);
  // "On" writes nothing for the links: the answer the new app pinned stays.
  assert.equal(applyPilotTrustAction(pinnedOn, { type: 'set_calendar_consent', granted: true, at: at(3) }).icsConsent, true, 'turning "Calendar" on rewrote the links answer');
  // The new app's own phone switch still keeps them.
  assert.equal(applyPilotTrustAction(pinnedOn, { type: 'set_calendar_consent', granted: false, at: at(3), keepLinks: true }).icsConsent, true);

  // Links the person turned off stay off, whatever the old switch does.
  const pinnedOff = applyPilotTrustAction(on, { type: 'set_ics_consent', granted: false, at: at(2) });
  const offAgain = applyPilotTrustAction(pinnedOff, { type: 'set_calendar_consent', granted: false, at: at(3) });
  assert.equal(offAgain.icsConsent, false, 'turning "Calendar" off forgot that the links were turned off');
  const onAgain = applyPilotTrustAction(offAgain, { type: 'set_calendar_consent', granted: true, at: at(4) });
  assert.equal(onAgain.icsConsent, false);
  assert.equal(icsConsentOf(onAgain), false, 'turning "Calendar" on brought back links the person turned off');
  assert.equal(icsConsentOf(applyPilotTrustAction(pinnedOff, { type: 'set_calendar_consent', granted: true, at: at(3) })), false);
});

// Review of #883: the operator's revoke is marked, and the account cannot undo it.
test('operator revoke: marked, kept by the reader, upgrades a self-stop, and refuses a resume', () => {
  const initial = createPilotTrustState('pilot-1', AT);
  const later = new Date(Date.parse(AT) + 60_000).toISOString();
  const after = new Date(Date.parse(AT) + 120_000).toISOString();
  const byOperator = applyPilotTrustAction(initial, { type: 'revoke', at: later, by: 'operator' });
  assert.equal(byOperator.revokedBy, 'operator');
  assert.equal(byOperator.revokedAt, later);
  assert.equal(requirePilotTrustState(JSON.parse(JSON.stringify(byOperator))).revokedBy, 'operator');
  assert.throws(() => applyPilotTrustAction(byOperator, { type: 'resume', at: after }), /operator/);
  // Deleting stays available.
  assert.ok(applyPilotTrustAction(byOperator, { type: 'delete', at: after }).deletedAt);

  // An operator stop on an account the person had already stopped is still the operator's.
  const selfStopped = applyPilotTrustAction(initial, { type: 'revoke', at: later });
  assert.equal(selfStopped.revokedBy, undefined);
  const upgraded = applyPilotTrustAction(selfStopped, { type: 'revoke', at: after, by: 'operator' });
  assert.equal(upgraded.revokedBy, 'operator');
  assert.equal(upgraded.revokedAt, later);
  assert.throws(() => applyPilotTrustAction(upgraded, { type: 'resume', at: after }), /operator/);

  // Anything else in the mark is not a trust record this server wrote.
  assert.throws(() => requirePilotTrustState({ ...byOperator, revokedBy: 'user' }), /revokedBy/);
  // A record with no mark reads without one, so nothing that already exists changes shape.
  assert.equal('revokedBy' in requirePilotTrustState(JSON.parse(JSON.stringify(selfStopped))), false);
});
