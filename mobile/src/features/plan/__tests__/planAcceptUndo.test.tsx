/**
 * Accepting the day's plan offers «استرجاع» (QA v3 V3-F14-05, owner decision A).
 *
 * Before this, «اقبل الخطة» left only «خطة جديدة» behind. Now the accept is
 * held for the toast's five seconds like every other change: the plan reads
 * as accepted at once, and «استرجاع» puts the proposal back with nothing sent.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { AppProvider } from '../../../state/AppContext';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import type { AuthUser } from '../../../auth/types';
import { PlanScreen } from '../../../screens/PlanScreen';
import { ToastHost } from '../../../ui/toast';
import { flushPendingCommits, pendingCommitCount } from '../../../state/undoWindow';
import type { DailyPlan, PlanSettings } from '../../../api/schemas/plan';
import en from '../../../i18n/locales/en.json';
import todayFixture from '../../../api/__fixtures__/plan.today.json';
import trustFixture from '../../../api/__fixtures__/trust.state.json';
import ackFixture from '../../../api/__fixtures__/analytics.ack.json';
import * as planEndpoints from '../../../api/endpoints/plans';
import * as trustEndpoints from '../../../api/endpoints/trust';
import * as analyticsEndpoints from '../../../api/endpoints/analytics';

const METRICS: Metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const USER: AuthUser = { uid: 'plan-undo-user', email: 'a@b.c', emailVerified: true, displayName: null, providerIds: ['password'] };
const DATE = '2026-08-09';
const BASE = todayFixture.plan as DailyPlan;
const SETTINGS_ON: PlanSettings = {
  enabled: true, deliveryLocalTime: '07:30', timezone: 'Asia/Jerusalem', nextRunAt: '2026-08-10T04:30:00.000Z', continuousReplanEnabled: true,
};

let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;

beforeEach(async () => {
  onlineManager.setOnline(true);
  await AsyncStorage.clear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
  jest.spyOn(planEndpoints, 'getPlan').mockResolvedValue(BASE as never);
  jest.spyOn(planEndpoints, 'getPlanSettings').mockResolvedValue(SETTINGS_ON as never);
  jest.spyOn(planEndpoints, 'actOnPlan').mockResolvedValue({ ...BASE, status: 'accepted' } as never);
  jest.spyOn(planEndpoints, 'markPlanOpened').mockResolvedValue(undefined as never);
  jest.spyOn(trustEndpoints, 'getTrust').mockResolvedValue(trustFixture as never);
  jest.spyOn(analyticsEndpoints, 'recordAnalyticsEvent').mockResolvedValue(ackFixture as never);
});

afterEach(async () => {
  await flushPendingCommits();
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
});

async function loaded() {
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <QueryClientProvider client={client}>
            <PlanScreen date={DATE} onBack={() => {}} />
            <ToastHost />
          </QueryClientProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
  await waitFor(() => expect(screen.queryByTestId('plan-accept')).not.toBeNull());
}

describe('accepting the plan (V3-F14-05)', () => {
  it('reads as accepted at once, offers «استرجاع», and sends accept only when the window closes', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('plan-accept'));
    await waitFor(() => expect(screen.queryByTestId('toast-undo')).not.toBeNull());
    expect(screen.getByTestId('toast-text').props.children).toBe(en.planAcceptedToast);
    expect(screen.queryByTestId('plan-accept')).toBeNull();
    expect(planEndpoints.actOnPlan).not.toHaveBeenCalled();
    await act(async () => { await flushPendingCommits(); });
    await waitFor(() => expect(planEndpoints.actOnPlan).toHaveBeenCalledTimes(1));
    expect(planEndpoints.actOnPlan).toHaveBeenCalledWith(DATE, { action: 'accept' }, { asUid: USER.uid });
  });

  it('«استرجاع» puts the proposal back and nothing is sent', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('plan-accept'));
    await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('toast-undo-button'));
    expect(pendingCommitCount()).toBe(0);
    await waitFor(() => expect(screen.queryByTestId('plan-accept')).not.toBeNull());
    await act(async () => { await flushPendingCommits(); });
    expect(planEndpoints.actOnPlan).not.toHaveBeenCalled();
  });

  // Review of #904: sent early by the background, the accept left a
  // «استرجاع» that did nothing. It goes with the send.
  it('an accept the background already sent takes its «استرجاع» away', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('plan-accept'));
    await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).not.toBeNull());
    await act(async () => { await flushPendingCommits(); });
    await waitFor(() => expect(planEndpoints.actOnPlan).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).toBeNull());
  });
});
