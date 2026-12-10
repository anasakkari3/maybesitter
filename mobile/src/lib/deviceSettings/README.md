# `src/lib/deviceSettings`

The one place in the app that may touch `AsyncStorage`.

`eslint.config.js` forbids it everywhere under `src/api`, `src/features` and
`src/screens` (UC-1.4 #148): commitment titles are the most personal thing this
product holds, neither platform encrypts app storage by default, and the
retired Flutter client's habit of persisting user edits locally must not come
back. Server state belongs in Firestore under the uid, where signing in on a
new device is what brings it back.

The rule's message names this directory as the sanctioned exception, alongside
`src/i18n/language.ts`. Three things live here, and each is admissible for the
same reason the language preference is:

- **`onboardingProgress.ts`** — whether this *install* has been through the
  first screen. Not content, and not even about the person: it is a fact about
  this copy of the app, cleared on sign-out. The account says the same thing
  for every other phone (see the module header).

- **`onboardingCompletion.ts`** (2026-12) — that this account finished the
  first screen here and the server has not been told yet: one word, keyed by
  account, removed once it has. Kept through a sign-out, because that is the
  only thing it is for. The header makes the full argument.

- **`reminderAsk.ts`** (2026-12) — how often this account was offered
  reminders on this phone: a count and two local dates. The notification
  permission belongs to the phone, so whether it was asked about does too. It
  holds nothing of what was saved.

- **`dailyQuestion.ts`** (2026-12) — when Today's small question was last
  asked here: local dates, a count, and the *names* of the questions already
  answered, never an answer. The answers themselves go to the account and to
  `routineCache.ts`, as they always did.

- **`routineCache.ts`** — the five coarse survey answers, as an offline copy.
  The canonical home is the account (`users/{uid}.profile.routine`, UC-2.7a
  #167) and the server is what the day is planned from; this exists so the
  survey works on a plane. They are enum choices about sleeping and focus
  hours, not free text, and the user can delete them from Settings, which
  deletes both copies.

- **`theme.ts`** — System / Light / Dark (UC-1.R2 #155). Three enum values
  about how a screen looks; it says nothing about what the person committed
  to. It is a *device* fact rather than an account one on purpose: somebody
  may want dark on the phone they read in bed and system on the tablet, and
  the scheme a screen should use is a property of the screen being looked at.

- **`awarenessStore.ts`** and **`hardReceiptQueue.ts`** (UC-3.11 #196,
  UC-3.12a #197) — notification state for this installation: commitment ids,
  instants and a boolean, never a title. The first is "the user said they
  know", the second is "this phone will ring for that Must reminder", waiting
  to be told to the server. Both are keyed by account and cleared on sign-out;
  each header makes the full argument. The awareness store's shapes and rules
  are in `awareness.ts`, which touches no storage, so the reminder planning can
  be loaded without a native module.

- **`actionOutbox.ts`** (UC-3.14 #200) — notification-button taps (Done,
  Later, the body tap) waiting to reach the server: a commitment id, an action,
  an instant and a random `clientActionId`, never a title. It is the one queue
  the client keeps, because a button pressed offline or with the app killed has
  nowhere else to wait; every item is an explicit tap. Keyed by account and
  cleared on sign-out.

- **`calendarBusy.ts`** and **`calendarDevice.ts`** (UC-3.1 #185, UC-3.2
  #186) — busy intervals and calendar/event ids for this phone's calendar;
  `calendarDevice.ts` also keeps which of this phone's calendars the user
  switched off for busy time (ids only). Each header makes the argument.

- **`placeReminders.ts`** (closure CL4) — saved places (a name and a pin) and
  the place reminders this phone is watching. The pins are the one thing the
  server is forbidden to hold, so the phone is their only home; the armed list
  carries the commitment title because a region crossing wakes the app with no
  network to ask. Keyed by account or cleared with it on sign-out and account
  deletion. The header makes the full argument.

Anything new here needs the same argument made in its own header, or it belongs
on the account instead.

- **`healthConnection.ts`** (Health → energy) — whether this installation reads
  Apple Health for this account, and when it last tried: a boolean and one
  instant, keyed by account. The HealthKit grant is a fact about this phone and
  iOS never tells an app a read was refused, so "turned on here" can only be
  remembered here. No sample, score or band is stored: the summary goes to the
  server and is read back from there. Disconnect removes it.

- **`visitThrottle.ts`** (proactive loop, review of 2026-10-03) — when this
  installation may next ask the server for suggestions because a screen
  opened: one instant per account, never anything the person wrote. It exists
  to keep passive visits from spending the shared model caps, including
  against a server that does not answer with its own limit; losing it costs
  one extra ask, so it is best effort and kept in memory first. The header
  makes the full argument.

- **`calendarChoice.ts`** (M5a R1.1) — which of this phone's calendars an
  account chose to read (ids only), the enrolment marker, the one pending
  selection operation (ids, a digest, an `opId` and an epoch), the "this phone
  was removed" barrier and the server-issued source id. Keyed by account. A
  calendar id means nothing on another phone, so the phone is its only home;
  an unreadable list blocks reading instead of reading everything. The header
  makes the full argument.

- **`sourceCredential.ts`** (M5a R1.1, M5A-R55-001) — this phone's calendar
  source credential for one account: a random installation id, a secret and a
  registration id, as one secure-store value, never in AsyncStorage. The
  server keeps only the secret's hash; without the secret no upload or clear
  from this phone is accepted. Keyed by account, minted once under a shared
  in-flight promise, deleted when the phone is removed. The header makes the
  full argument.

- **`m5aNotices.ts`** (M5a R4.1) — that this account declined the one-time
  monitoring upgrade notice on this phone: one instant per account. Losing it
  asks the question once more; nothing changes without a tap. The header
  makes the argument.

- **`returnVisit.ts`** (launch lane `return`) — when this account last used
  the app on this phone, and for the rest of a return day the ids it set
  aside with one tap: instants and ids, never anything the person wrote. It
  is about this phone and must not become a record of absence on the server.
  Keyed by account; best effort. The header makes the full argument.
- **`suggestionsOffer.ts`** (launch, owner decision 2026-12-10) — that this
  account answered Today's one-time offer to turn the next step back on: one
  instant per account. Unreadable counts as answered, so nobody is asked
  twice. The header makes the argument.
