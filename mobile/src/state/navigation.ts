import type { Screen } from './types';

/**
 * Navigation as a history, not a `prev` (Round 2, Phase B).
 *
 * Round 1 kept one `prev: Screen`. That is a single step of memory, so
 * Today → Plan → Details → back arrived on Plan, and back again arrived on
 * *Details* — `prev` had been overwritten by the second push. Every settings
 * leaf worked around it by being handed `onBack={() => go('settings')}`, which
 * is a hard-coded destination pretending to be history, and which pushed a
 * second copy of Trust when Knows went back to it.
 *
 * The shell is four tabs, each with its own stack, and *tasks* — full-screen
 * flows such as capture — layered over whichever tab is current. That is what
 * this models, with the app's own flat `Screen` names kept as the entries, so
 * no screen has to be renamed to be reachable.
 *
 *   tab      today · calendar («الخطة») · things («أشيائي») · watching
 *            («يتابع لك») — the roots (Stitch redesign, 2026-10-02); the bar
 *            and the «احكيها» pill are visible only when the current tab's
 *            stack is empty and no task is open.
 *   settings is not a tab any more. The avatar in each tab root's header
 *            pushes it onto the tab it was opened from, so it shows without
 *            the bar, and back (on screen or Android's) returns to that tab.
 *   stack    what has been pushed on top of that tab's root, in order.
 *   task     a flow that owns the whole screen until it is closed. Back
 *            closes it and returns to exactly where the tab was.
 *   over     screens opened *from* the task (capture's "why are you
 *            asking?" → Trust → Knows). They sit on top of the task and
 *            back walks down them to the task, which is still open, with
 *            its draft or its shared payload where the user left it.
 *
 * Every entry carries its own parameters (`detailId`, `planDate`), so two
 * details screens in one stack each know which commitment they are.
 *
 * All of this is pure: the reducer functions below take a `Nav` and return a
 * new one, and the derived `screen / detailId / planDate` the screens already
 * read are computed from it by `derive`. `AppContext` owns the state; this
 * file owns the rules, and a test can drive Today → Plan → Details → back →
 * back → Today without rendering anything.
 */
export type Tab = 'today' | 'calendar' | 'things' | 'watching';
export const TABS: readonly Tab[] = ['today', 'calendar', 'things', 'watching'];

export type Entry = {
  name: Screen; detailId?: string; planDate?: string; goalId?: string;
  /** M5b-2a: the memory row «صحّحها» opened Memory on (R2). */
  memoryFocusId?: string;
  /**
   * «اعمللي خطة» from a capture's saved line (M3b, R3-006): the goal's page
   * starts its plan once, then clears this before any side effect, so a
   * remount or a back navigation never starts it again (R4-003).
   */
  startPlan?: true;
  /**
   * Set on a task entry when back returns to it from a screen opened over it.
   * The flow is showing again, not starting: capture reads this and keeps the
   * draft instead of opening a fresh one. A fresh open never carries it.
   */
  resumed?: true;
};

export type Nav = {
  tab: Tab;
  stacks: Record<Tab, Entry[]>;
  task: Entry | null;
  /** Screens opened from the task, bottom first. Empty whenever `task` is null. */
  over: Entry[];
};

/**
 * Screens that own the whole display while they are open. Back closes them;
 * the tab underneath is untouched. `capture` is the flow, `share` is what
 * another app handed over, `deleteAccount` is a one-way door with its own
 * receipt, and the development calendar demo is outside the product.
 */
const TASKS: ReadonlySet<Screen> = new Set<Screen>(['capture', 'share', 'deleteAccount', 'calendarDemo']);

/**
 * Where a settings leaf *arrives* from outside (a link or a notification):
 * Today, with the Settings root and then the leaf pushed on it — so back
 * walks leaf → Settings → Today.
 *
 * A leaf *pushed* from inside the app is not moved here. It used to be —
 * Goals → Knows, Plan → notification settings, capture's "why are you asking"
 * → Trust all jumped to the Settings tab on a fresh stack, so back landed on
 * a Settings root the user never saw, and the tab they came from kept a
 * half-walked stack to reopen later. A push now stays where it was made —
 * on the tab, or over the open task — so back is always the screen the user
 * was just on, and capture's draft or a share's payload is still there.
 */
const SETTINGS_LEAVES: ReadonlySet<Screen> = new Set<Screen>([
  'myMaybeSitter', 'integrations', 'googleIntegration', 'personalization', 'backgroundActivity',
  'trust', 'knows', 'memory', 'aiImport', 'feedbackHistory', 'activity', 'routineSettings', 'aboutYou', 'weeklyBlocks', 'readinessSettings',
  'notificationsSettings', 'calendarSettings', 'calendarFeeds', 'footballSettings', 'featuresSettings', 'categorySettings',
  'widgetSettings', 'places', 'about', 'langAppearance', 'account', 'sources',
]);

export const initialNav: Nav = { tab: 'today', stacks: { today: [], calendar: [], things: [], watching: [] }, task: null, over: [] };

export function isTab(name: Screen): name is Tab {
  return (TABS as readonly string[]).includes(name);
}

export function isTask(name: Screen): boolean {
  return TASKS.has(name);
}

/** What is on screen, and the parameters it was opened with. */
export function derive(nav: Nav): {
  screen: Screen; detailId: string | null; planDate: string | null; goalId: string | null; taskResumed: boolean; showTabs: boolean;
  startPlan: boolean; memoryFocusId: string | null;
} {
  const top = nav.over[nav.over.length - 1] ?? nav.task ?? nav.stacks[nav.tab][nav.stacks[nav.tab].length - 1] ?? null;
  return {
    screen: top?.name ?? nav.tab,
    detailId: top?.detailId ?? null,
    planDate: top?.planDate ?? null,
    goalId: top?.goalId ?? null,
    startPlan: top?.startPlan === true,
    memoryFocusId: top?.memoryFocusId ?? null,
    taskResumed: top !== null && top === nav.task && nav.task.resumed === true,
    showTabs: nav.task === null && nav.stacks[nav.tab].length === 0,
  };
}

/** Whether back has anywhere to go. False at a tab root, where the platform decides. */
export function canGoBack(nav: Nav): boolean {
  return nav.task !== null || nav.stacks[nav.tab].length > 0;
}

/**
 * Back: step down the screens opened over the task (landing on the task again,
 * resumed), else close the task, else pop the current tab's stack, else nothing.
 */
export function back(nav: Nav): Nav {
  if (nav.task && nav.over.length > 0) {
    const over = nav.over.slice(0, -1);
    return { ...nav, over, task: over.length === 0 ? { ...nav.task, resumed: true } : nav.task };
  }
  if (nav.task) return { ...nav, task: null };
  const stack = nav.stacks[nav.tab];
  if (stack.length === 0) return nav;
  return { ...nav, stacks: { ...nav.stacks, [nav.tab]: stack.slice(0, -1) } };
}

/**
 * Switch to a tab. Tapping the tab you are already on returns to its root,
 * the way every platform tab bar does; tapping another keeps that tab's stack
 * exactly as it was left. Any open task is closed — a tab tap is an
 * unambiguous "leave this".
 */
export function switchTab(nav: Nav, tab: Tab): Nav {
  const stacks = nav.tab === tab ? { ...nav.stacks, [tab]: [] } : nav.stacks;
  return { tab, stacks, task: null, over: [] };
}

/** Two entries are the same step when the screen and every parameter match. */
function sameEntry(a: Entry, b: Entry): boolean {
  return a.name === b.name && a.detailId === b.detailId && a.planDate === b.planDate && a.goalId === b.goalId
    && a.startPlan === b.startPlan && a.memoryFocusId === b.memoryFocusId;
}

/** The screen on top, without its one-shot `startPlan` (R4-003). */
export function clearStartPlan(nav: Nav): Nav {
  const strip = (entries: Entry[]): Entry[] => {
    const top = entries[entries.length - 1];
    if (!top?.startPlan) return entries;
    const { startPlan: _consumed, ...rest } = top;
    return [...entries.slice(0, -1), rest];
  };
  if (nav.over.length > 0) return { ...nav, over: strip(nav.over) };
  if (nav.task) return nav;
  return { ...nav, stacks: { ...nav.stacks, [nav.tab]: strip(nav.stacks[nav.tab]) } };
}

/** Add `entry` on top of `stack`, or return to it if it is already there. */
function stackWith(stack: Entry[], entry: Entry): Entry[] {
  const at = stack.findIndex((e) => sameEntry(e, entry));
  return at === -1 ? [...stack, entry] : stack.slice(0, at + 1);
}

/**
 * Push onto the current tab — whatever the screen, settings leaves included —
 * so back returns to the screen the user was on. With a task open, the screen
 * goes over the task instead, and back returns to the task as it was left.
 *
 * A screen that is already in this tab's stack is returned to, not pushed a
 * second time: Background activity → builder → Create → Background activity
 * would otherwise be `[activity, builder, activity]`, and back would walk
 * through a builder that is already finished. The screen on top is the same
 * rule's simplest case — a double tap on a row must not need two backs.
 */
export function push(nav: Nav, entry: Entry): Nav {
  if (nav.task) return { ...nav, over: stackWith(nav.over, entry) };
  return { ...nav, stacks: { ...nav.stacks, [nav.tab]: stackWith(nav.stacks[nav.tab], entry) } };
}

/**
 * «ارجع للأهداف» from one goal: back to the goals list under it, or — when the
 * goal was opened from elsewhere, such as the chat's saved line (M3b) — the
 * list in the goal's place, so the words say where it goes.
 */
export function backToGoals(nav: Nav): Nav {
  const stack = nav.task ? nav.over : nav.stacks[nav.tab];
  const under = stack[stack.length - 2];
  if (under?.name === 'goalExecution' && !under.goalId) return back(nav);
  return replace(nav, { name: 'goalExecution' });
}

/**
 * Leave the screen on top for another, in its place: a finished flow (the
 * watch builder after Create) hands over to its result, and back from the
 * result skips the flow. Same no-duplicate rule as `push`.
 */
export function replace(nav: Nav, entry: Entry): Nav {
  if (nav.task && nav.over.length > 0) return push({ ...nav, over: nav.over.slice(0, -1) }, entry);
  // A finished task hands over to a screen on the tab underneath.
  if (nav.task) return push({ ...nav, task: null, over: [] }, entry);
  const stack = nav.stacks[nav.tab];
  return push({ ...nav, stacks: { ...nav.stacks, [nav.tab]: stack.slice(0, -1) } }, entry);
}

/**
 * Open a task over the current tab. Opening the task that is already open
 * keeps it — and, from a screen opened over it, returns to it as it was left.
 */
export function openTask(nav: Nav, entry: Entry): Nav {
  if (nav.task?.name === entry.name) {
    return nav.over.length === 0 ? nav : { ...nav, over: [], task: { ...nav.task, resumed: true } };
  }
  return { ...nav, task: entry, over: [] };
}

/** Close whatever task is open; the tab underneath is exactly as it was. */
export function closeTask(nav: Nav): Nav {
  return nav.task ? { ...nav, task: null, over: [] } : nav;
}

/**
 * Open a tab's root from inside the app — «شوف يومي» on the assistant, "see
 * all" on Today. The person asked for that root, so it is what shows, and
 * the stack they left on the tab they were on is closed: otherwise tapping
 * that tab later reopens a screen from the middle of an abandoned walk.
 * (A tap on the tab bar is `switchTab`, which keeps every stack.)
 */
export function goToRoot(nav: Nav, tab: Tab): Nav {
  return { tab, stacks: { ...nav.stacks, [nav.tab]: [], [tab]: [] }, task: null, over: [] };
}

/**
 * Go somewhere by name, the way Round 1's `go(screen)` was called from
 * everywhere. A tab root opens (see `goToRoot`); a task opens; anything else
 * — Settings included — is pushed onto the current tab.
 */
export function go(nav: Nav, name: Screen): Nav {
  if (isTab(name)) return goToRoot(nav, name);
  if (isTask(name)) return openTask(nav, { name });
  return push(nav, { name });
}

/**
 * Arrive from outside — a notification tap or a deep link.
 *
 * The person tapped a thing and expects that thing, with *its* natural way
 * back underneath: a plan's back is Today, a commitment's back is Today.
 * Whatever they were doing before the tap is not kept under it, because
 * "back" from a notification that took over the screen should not land on a
 * half-finished settings edit from an hour ago.
 */
export function arrive(nav: Nav, entry: Entry): Nav {
  if (isTab(entry.name)) return switchTab(initialNav, entry.name);
  if (isTask(entry.name)) return { ...switchTab(initialNav, 'today'), task: entry };
  // Settings and its leaves arrive on Today with the Settings root under the
  // leaf, which is where the avatar would have opened them from.
  const stack: Entry[] = entry.name === 'settings' ? [entry]
    : SETTINGS_LEAVES.has(entry.name) ? [{ name: 'settings' }, entry] : [entry];
  return { tab: 'today', stacks: { ...initialNav.stacks, today: stack }, task: null, over: [] };
}
