export type Imp = 'must' | 'should' | 'nice';

// Only four states exist in the product: active, done, rearranged (an active
// item with a new time) and dropped on purpose. There is no "overdue".
export type Status = 'active' | 'done' | 'dropped';

/**
 * A string from the design's sample week, in the languages it was written in.
 *
 * Deliberately **not** `Record<Lang, string>` now that Hebrew is a language the
 * UI can be set to. This is fixture copy — the round-1 prototype's seven
 * commitments. The placeholder store was replaced by
 * `/api/mobile/commitments/*` (UC-2.R3, #173). Real commitment titles come
 * from the account as one plain string in whatever
 * language the user wrote them in; they are never translated, which is the
 * whole reason `isolateAuto` exists. Machine-translating seven placeholder
 * titles into a third language would be inventing content to satisfy a type.
 *
 * So Hebrew is optional here and `titleOf` falls back in the open.
 */
export type Localized = { ar: string; en: string; he?: string };

export type Commitment = {
  id: string;
  title: Localized;
  day: number; // index into the legacy design fixture week that starts Sunday 6 Sept
  h: number | null;
  m: number;
  dur: number; // minutes
  imp: Imp;
  status: Status;
  locked?: boolean;
};

export type Proposal = {
  id: string;
  title: string;
  day: number;
  h: number | null;
  m: number;
  imp: Imp;
  c: number; // colour index linking the card to its span in the sentence
  needsTime?: boolean;
  ambiguous?: boolean;
  big?: boolean;
};

export type Part = { text: string; c: number };

export type Screen =
  | 'myMaybeSitter' | 'integrations' | 'googleIntegration' | 'actionModes'
  | 'addToMaybeSitter' | 'goalExecution' | 'personalization' | 'patchReview'
  | 'backgroundActivity' | 'habitDetail' | 'watchBuilder'
  | 'commitments' | 'contextualAssistant'
  | 'today'
  | 'calendar'
  // The two hubs the Stitch redesign added to the bar (2026-10-02): «أشيائي»
  // (commitments, goals, habits, ideas, recent saves) and «يتابع لك»
  // (questions, suggestions, watches). Both are tab roots.
  | 'things'
  | 'watching'
  // Opened from the avatar in a tab root's header and pushed onto that tab;
  // not a tab since the Stitch redesign.
  | 'settings'
  | 'settingsDay' | 'settingsConnections' | 'settingsAlerts' | 'settingsPrivacy' | 'settingsApp'
  | 'details'
  // One entry for the whole capture flow (UC-2.R2, #172). Review and success
  // are not screens any more: which one shows is derived from the flow's own
  // status, so there is no second place for it to be recorded wrongly.
  | 'capture'
  // What another app handed over, before anything is done with it (UC-3.0,
  // #183). One entry, like capture: the preview, the refusal and the "not yet"
  // notice are derived from the share flow's own status rather than recorded
  // twice. A successful analyze leaves here for `capture`, which is where the
  // ordinary review and confirm live.
  | 'share'
  // Development only, and additionally behind an env flag: the Google Calendar
  // verification demo (src/screens/CalendarDemoScreen.tsx, UC-1.8 #152).
  | 'calendarDemo'
  // Settings → Account → Delete account (UC-1.5 #149).
  | 'deleteAccount'
  // Settings sub-screens (UC-2.R4 #174). Flat rather than nested: `Root` is a
  // switch, and a route tree for seven leaves would be a navigation library
  // this app has deliberately not taken on.
  | 'trust'
  | 'knows'
  // Trust → Knows → everything it remembers, with provenance (UC-3.16, #202).
  | 'memory'
  /** Bringing context over from another AI assistant. One entry for the whole
   *  flow — pick, hand off, paste, review — because which step shows is derived
   *  from the flow's own status, as capture's is. */
  | 'aiImport'
  | 'feedbackHistory'
  // Settings → Your activity (UC-3.15, #201). A sub-screen rather than a fifth
  // tab: the tab bar is Today · Calendar · Say it · Settings and what belongs
  // in it is a design decision, not an implementation detail of this feature.
  | 'activity'
  | 'routineSettings'
  // «نبذة عنك»: tell it about your life, outside onboarding (2026-12).
  | 'aboutYou'
  // Settings → Weekly fixed time («الثابت الأسبوعي»): the blocks that are the
  // same hours every week — list, pause, change, delete, add.
  | 'weeklyBlocks'
  | 'readinessSettings'
  // Settings → Your context → Financial context (#financial-v1). What is
  // available, what is due before the next income, and what is left — read
  // only, and shown rather than acted on.
  | 'financialContext'
  | 'notificationsSettings'
  // Settings → Calendar (UC-3.1, #185). Where confirmed commitments are
  // written, which calendar on this device, and the way to take them back.
  | 'calendarSettings'
  // Settings → Home screen widget (UC-3.R1, #203). Whether commitment titles
  // may appear on this phone's home and lock screens, with a preview.
  | 'widgetSettings'
  // Settings → My places (closure CL4). Home, Work and the rest, pinned from
  // where the phone is; the pins stay on the phone.
  | 'places'
  // Settings → Football (football fixtures MVP, Task 11). Pick clubs, see
  // the matches following them just projected, dismiss the ones you don't want.
  | 'footballSettings'
  // Settings → Features («الميزات»): the core and the add-ons, the person's
  // switch for each add-on, and this month's allowance. Offered only while the
  // server's gate is not `off`.
  | 'featuresSettings'
  // Settings → Calendar → Calendar links (UC-3.4, #188). Subscribed ICS
  // feeds and the deadlines they propose.
  | 'calendarFeeds'
  // Settings → Categories (#415). Which parts of life this account uses, and
  // whether the lists carry a filter bar.
  | 'categorySettings'
  // Round 2 (Phase I): language and appearance as pickers rather than rows
  // that cycle; the account as its own screen; and a "sources" hub for the
  // things that can put commitments into a day on their own.
  | 'langAppearance'
  | 'account'
  | 'sources'
  | 'about'
  // Calendar → Considering / Waiting (#519). Things the person has not decided
  // on: no time, no importance, nothing on the day. Reached from the week
  // ahead, because that is where somebody goes to look at what is coming and
  // notice what they have not decided yet.
  | 'seeds'
  // «ما اتصرّفت فيها» (lane E2): ended appointments and passed deadlines,
  // still open. Pushed from Today's quiet entry row.
  | 'unhandled'
  // Today's plan (UC-3.10b, #195). Reached from the morning notification's
  // deep link and from Settings, and carrying its own date in `planDate`
  // rather than deriving one: the link names the day the plan is for, and a
  // screen that recomputed "today" would open a different plan from the one
  // the notification was about for anybody tapping it just after midnight.
  | 'plan'
  // Weekly planning mode, «خطّط أسبوعي» (CL5b). One card per day for today
  // and the six after it; reached from «اختار شو بدك تعمل» and from the
  // Calendar tab's header. Pushed onto whichever tab it was opened from.
  | 'weekPlan';

export type CapState = 'idle' | 'listening' | 'transcript' | 'typing' | 'processing' | 'nothing';

/**
 * `rearrange` is gone (UC-2.R3, #173): three of its four choices operated on a
 * duration and a scope the domain does not have, and only ever showed a toast.
 * `postpone` is the transition the actions route actually implements.
 */
export type Sheet =
  | null
  // `clarify` and `readings` were the mock capture flow's sheets. UC-2.5
  // (#165) renders the server's own question against the live proposal, so a
  // second clarify state would be a second thing to wire up by mistake.
  | 'postpone'
  | 'edit'
  | 'confirmDrop'
  | 'confirmDelete'
  // «حضّرني» (CL5a): notes about one meeting, for the block in
  // `AppState.meetingPrep`.
  | 'meetingPrep';

/**
 * The meeting a «حضّرني» sheet is about: a busy block's times, or a
 * commitment's. Times only — a calendar event's title is never read.
 */
export type MeetingPrepTarget = {
  startAt: string;
  endAt: string | null;
  /** The person's title names an appointment (a dentist, an exam), not a meeting: the sheet says «الموعد». */
  appointment?: true;
  /**
   * The commitment it is for, when it is one (audit 2026-10-03 #3): the
   * server reads that commitment's own title to tell an exam, which wants a
   * day of lead, from a meeting, which wants an hour. Never a calendar title.
   */
  commitmentId?: string;
};

/**
 * A write that worked, said once at the bottom of the screen (Round 2). It
 * fades on its own; `undo`, when the write can be taken back within the
 * window, is the one action it carries.
 */
export type Toast = { id: number; text: string; undo?: (() => void) | undefined };

export type ExampleKey = 'doctor' | 'report' | 'sami' | 'study' | 'hi';

export type ThemePref = 'system' | 'light' | 'dark';
