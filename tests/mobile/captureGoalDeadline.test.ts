/**
 * QA v3 V3-F22-08 (owner decision E): «I have to run a 10k race by April 1»
 * from the goal entry became the card «Goal / Run a 10k race» with no date,
 * and the reply still asked «What time is "Run a 10k race"?» — a question the
 * dated item asked before it became a goal, which a goal never asks.
 *
 * The goal card carries the day it is due by (`deadline`), the reply asks for
 * no hour, and the saved goal keeps the day in its words, so it is not shown
 * on the card and then lost.
 *
 * Reference: Wednesday 2026-10-07 10:00 Asia/Jerusalem (the M2b harness).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { modelFirstAnswer, modelItem } from '../acceptance/m2b/support.ts';
import { beginModel, confirm, end, goalsOf, savedGoals, say, show } from '../acceptance/m3b/support.ts';

const DEADLINE = '2027-04-01';
// The MSA ask (#909) is «متى تريد «…»؟ حدّد اليوم والساعة.»; the older one said «أي ساعة».
const TIME_QUESTION = /what time|which day|when|أي ساعة|(?<![\p{L}\p{M}])متى(?![\p{L}\p{M}])|اليوم والساعة|באיזו שעה/iu;

function race(language: 'en' | 'ar') {
  const text = language === 'en' ? 'I have to run a 10k race by April 1' : 'لازم أركض سباق 10 كيلو قبل 1 نيسان';
  const title = language === 'en' ? 'Run a 10k race' : 'أركض سباق 10 كيلو';
  const reply = language === 'en' ? 'I have "Run a 10k race" by April 1. You can confirm it below.' : 'عندك «أركض سباق 10 كيلو» قبل 1 نيسان. أكّده من تحت.';
  return { text, title, reply };
}

for (const language of ['en', 'ar'] as const) {
  test(`V3-F22-08 (${language}) a dated goal keeps its deadline on the card and is never asked for an hour`, async () => {
    const { text, title, reply } = race(language);
    const uid = beginModel({}, modelFirstAnswer(reply, 'propose', [{ ...modelItem(title, DEADLINE, null), kind: 'goal', source: text }]));
    try {
      const answer = await say(uid, text, { entry: 'goal', locale: language });
      const goals = goalsOf(answer) as Array<{ title: string; deadline?: string }>;
      assert.equal(goals.length, 1, `no goal card: ${show(answer.proposal)}`);
      assert.equal(goals[0]!.deadline, DEADLINE, `the goal card lost its deadline: ${show(goals[0])}`);
      assert.doesNotMatch(answer.reply, TIME_QUESTION, `a goal was asked for an hour: ${answer.reply}`);
      assert.equal((answer as { asked?: unknown }).asked ?? null, null, 'the reply still records an asked question');
    } finally { end(); }
  });
}

test('V3-F22-08 the saved goal keeps the deadline the card showed', async () => {
  const { text, title, reply } = race('en');
  const uid = beginModel({}, modelFirstAnswer(reply, 'propose', [{ ...modelItem(title, DEADLINE, null), kind: 'goal', source: text }]));
  try {
    const answer = await say(uid, text, { entry: 'goal', locale: 'en' });
    const goal = goalsOf(answer)[0]!;
    const result = await confirm(uid, answer.proposal!, { goals: [goal.goalItemId] });
    assert.equal(result.status, 200, show(result.body));
    const [saved] = await savedGoals(uid);
    assert.ok(saved, 'no goal saved');
    assert.match(String(saved.content), /10k/);
    assert.match(String(saved.content), /2027/, `the saved goal lost its deadline: ${show(saved)}`);
    assert.match(String(saved.content), /April/, `the deadline is not in words: ${show(saved)}`);
  } finally { end(); }
});

test('V3-F22-08 a goal with no date has no deadline, and its words are saved as they are', async () => {
  const text = 'I want to get fitter';
  const uid = beginModel({}, modelFirstAnswer('Got it: get fitter. Confirm below.', 'propose', [
    { ...modelItem('Get fitter', null, null), type: 'informational_context', kind: 'goal', source: text },
  ]));
  try {
    const answer = await say(uid, text, { entry: 'goal', locale: 'en' });
    const goal = goalsOf(answer)[0] as { goalItemId: string; title: string; deadline?: string };
    assert.ok(goal, `no goal card: ${show(answer.proposal)}`);
    assert.equal(goal.deadline, undefined);
    await confirm(uid, answer.proposal!, { goals: [goal.goalItemId] });
    const [saved] = await savedGoals(uid);
    assert.equal(saved?.content, goal.title);
  } finally { end(); }
});
