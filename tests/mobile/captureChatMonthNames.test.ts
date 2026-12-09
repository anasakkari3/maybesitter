/**
 * V3-F06-04 (small decisions 2026-12-08, item 7): the chat reply and the cards
 * named one day two ways — the reply «25 تشرين الثاني», the card «25 نوفمبر».
 * The reply now uses the cards' month names. Scripted replies only: no model
 * is called.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { safeChatReply, withCardMonthNames } from '../../lib/services/captureChat/chatReply.ts';

test('the reply names the month as the card does', () => {
  const { reply } = safeChatReply('تمام، «موعد الدكتور» يوم 25 تشرين الثاني. أكّد من تحت.', { language: 'ar', proposal: null });
  assert.match(reply, /25 نوفمبر/);
  assert.doesNotMatch(reply, /تشرين/);
});

test('every Levantine month name becomes the card name', () => {
  const pairs: Array<[string, string]> = [
    ['1 كانون الثاني', '1 يناير'], ['2 شباط', '2 فبراير'], ['3 آذار', '3 مارس'], ['4 نيسان', '4 أبريل'],
    ['5 أيار', '5 مايو'], ['6 حزيران', '6 يونيو'], ['7 تموز', '7 يوليو'], ['8 آب', '8 أغسطس'],
    ['9 أيلول', '9 سبتمبر'], ['10 تشرين الأول', '10 أكتوبر'], ['11 تشرين الثاني', '11 نوفمبر'], ['12 كانون الأول', '12 ديسمبر'],
    ['بأول تشرين الثاني', 'بأول نوفمبر'],
  ];
  for (const [said, card] of pairs) assert.equal(withCardMonthNames(said, 'ar'), card, said);
});

test('a word that is not a month stays as written', () => {
  // «آب»/«اب» away from a day number, and words that only contain a month name.
  assert.equal(withCardMonthNames('بدك تحكي مع اب سامي؟', 'ar'), 'بدك تحكي مع اب سامي؟');
  assert.equal(withCardMonthNames('موعد التموزية', 'ar'), 'موعد التموزية');
  assert.equal(withCardMonthNames('On 25 November.', 'en'), 'On 25 November.');
});
