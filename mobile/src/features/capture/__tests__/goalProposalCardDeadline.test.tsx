/**
 * QA v3 V3-F22-08 (owner decision E): the chat's goal card showed «Goal / Run
 * a 10k race» without the April 1 the person said. A goal card shows the day
 * it is due by, in words, and says it to a screen reader too.
 */
import React from 'react';
import { afterEach, beforeEach, expect, it } from '@jest/globals';
import { cleanup, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppProvider } from '../../../state/AppContext';
import { LANGUAGE_STORAGE_KEY } from '../../../i18n/language';
import { captureGoalProposalSchema } from '../../../api/schemas/capture';
import { stripIsolates } from '../../../i18n/bidi';
import { GoalProposalCard } from '../ProposalPointCards';

const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const goal = (deadline?: string) => captureGoalProposalSchema.parse({
  goalItemId: 'goal-item-1', pointId: 'point-1', title: 'Run a 10k race', ...(deadline ? { deadline } : {}),
});

async function show(lang: 'en' | 'ar', deadline?: string) {
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  await render(<SafeAreaProvider initialMetrics={metrics}><AppProvider>
    <GoalProposalCard goal={goal(deadline)} selected onToggle={() => undefined} />
  </AppProvider></SafeAreaProvider>);
  await waitFor(() => expect(screen.queryByTestId('capture-goal-point-1')).not.toBeNull());
}

beforeEach(async () => { await AsyncStorage.clear(); });
afterEach(cleanup);

it('the schema keeps the deadline the server sends', () => {
  expect(goal('2027-04-01').deadline).toBe('2027-04-01');
});

it('shows the deadline in words under the goal, and says it with the card', async () => {
  await show('en', '2027-04-01');
  await waitFor(() => expect(screen.queryByTestId('capture-goal-deadline-point-1')).not.toBeNull());
  expect(stripIsolates(String(screen.getByTestId('capture-goal-deadline-point-1').props.children))).toBe('Deadline: April 1, 2027');
  expect(stripIsolates(screen.getByTestId('capture-goal-point-1').props.accessibilityLabel)).toContain('Deadline: April 1, 2027');
});

it('in Arabic the deadline line reads with Latin digits', async () => {
  await show('ar', '2027-04-01');
  await waitFor(() => expect(screen.queryByTestId('capture-goal-deadline-point-1')).not.toBeNull());
  const line = stripIsolates(String(screen.getByTestId('capture-goal-deadline-point-1').props.children));
  expect(line.startsWith('الموعد النهائي: ')).toBe(true);
  expect(line).toContain('2027');
});

it('a goal with no deadline shows no deadline line', async () => {
  await show('en');
  expect(screen.queryByTestId('capture-goal-deadline-point-1')).toBeNull();
});
