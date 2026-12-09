/**
 * One undo pattern everywhere (QA v3, owner decision A).
 *
 * Done, drop and postpone from any surface take the same path as Details'
 * «تمّت»: the change shows at once, the toast offers «استرجاع» for its five
 * seconds, and the request is sent only when the window closes. When the
 * window has already sent a done or a drop (the app went to the background),
 * the same button asks the server to reopen it (V3-F12-01).
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { AppProvider } from '../../../state/AppContext';
import { AuthProvider } from '../../../auth/AuthProvider';
import { createFakeAuthRepository } from '../../../auth/fakeAuthRepository';
import { resetAuthForTests, setAuthRepository } from '../../../api/auth';
import type { AuthUser } from '../../../auth/types';
import { ToastHost } from '../../../ui/toast';
import { Btn, Txt } from '../../../ui/primitives';
import { flushPendingCommits, pendingCommitCount } from '../../../state/undoWindow';
import { useUndoableAction } from '../useUndoableAction';
import { formatRelativeDay, formatTime } from '../../../i18n/format';
import { fill, ltr } from '../../../i18n/strings';
import en from '../../../i18n/locales/en.json';
import * as commitmentEndpoints from '../../../api/endpoints/commitments';

jest.mock('../../../i18n/timezone', () => ({
  ...(jest.requireActual('../../../i18n/timezone') as object),
  useTimeZone: () => 'Asia/Jerusalem',
}));

const METRICS: Metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const USER: AuthUser = { uid: 'undo-user', email: 'a@b.c', emailVerified: true, displayName: null, providerIds: ['password'] };
const ID = 'c-7';

let client: QueryClient;
let repository: ReturnType<typeof createFakeAuthRepository>;

function Harness({ until }: { until: string }) {
  const run = useUndoableAction();
  return <>
    <Btn testID="do-complete" label="done" onPress={() => run({ id: ID, action: 'complete' })}><Txt>done</Txt></Btn>
    <Btn testID="do-cancel" label="drop" onPress={() => run({ id: ID, action: 'cancel' })}><Txt>drop</Txt></Btn>
    <Btn testID="do-postpone" label="later" onPress={() => run({ id: ID, action: 'postpone', postponedUntil: until })}><Txt>later</Txt></Btn>
  </>;
}

const UNTIL = new Date(Date.now() + 60 * 60 * 1000).toISOString();

async function show() {
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppProvider>
        <AuthProvider repository={repository} isDevBundle={false}>
          <QueryClientProvider client={client}>
            <Harness until={UNTIL} />
            <ToastHost />
          </QueryClientProvider>
        </AuthProvider>
      </AppProvider>
    </SafeAreaProvider>,
  );
}

function sent() {
  return jest.spyOn(commitmentEndpoints, 'actOnCommitment')
    .mockResolvedValue({ data: { success: true, id: ID, commitment: {} }, etag: 'W/"v2"' } as never);
}

beforeEach(() => {
  onlineManager.setOnline(true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  repository = createFakeAuthRepository({ initialUser: USER });
  setAuthRepository(repository);
});

afterEach(async () => {
  await flushPendingCommits();
  client.clear();
  resetAuthForTests();
  jest.restoreAllMocks();
});

describe.each<['complete' | 'cancel', string, string]>([
  ['complete', 'do-complete', en.toastDone],
  ['cancel', 'do-cancel', en.toastDrop],
])('%s', (action, button, message) => {
  it('says it with «استرجاع» and sends only when the window closes', async () => {
    const act_ = sent();
    await show();
    await fireEvent.press(screen.getByTestId(button));
    await waitFor(() => expect(screen.queryByTestId('toast-undo')).not.toBeNull());
    expect(screen.getByTestId('toast-text').props.children).toBe(message);
    expect(act_).not.toHaveBeenCalled();
    await act(async () => { await flushPendingCommits(); });
    await waitFor(() => expect(act_).toHaveBeenCalledTimes(1));
    expect(act_.mock.calls[0]![1]).toBe(action);
  });

  it('«استرجاع» inside the window sends nothing at all', async () => {
    const act_ = sent();
    await show();
    await fireEvent.press(screen.getByTestId(button));
    await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('toast-undo-button'));
    expect(pendingCommitCount()).toBe(0);
    await act(async () => { await flushPendingCommits(); });
    expect(act_).not.toHaveBeenCalled();
  });

  it('«استرجاع» after the window already sent it asks the server to reopen it', async () => {
    const act_ = sent();
    await show();
    await fireEvent.press(screen.getByTestId(button));
    await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).not.toBeNull());
    // The app went to the background and came back with the toast still up.
    await act(async () => { await flushPendingCommits(); });
    await waitFor(() => expect(act_).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByTestId('toast-undo-button'));
    await waitFor(() => expect(act_).toHaveBeenCalledTimes(2));
    expect(act_.mock.calls[1]![1]).toBe('reopen');
  });
});

describe('postpone', () => {
  it('says the new time, with «استرجاع», and sends only when the window closes', async () => {
    const act_ = sent();
    await show();
    await fireEvent.press(screen.getByTestId('do-postpone'));
    await waitFor(() => expect(screen.queryByTestId('toast-undo')).not.toBeNull());
    const when = `${formatRelativeDay(new Date(UNTIL), { locale: 'en', timeZone: 'Asia/Jerusalem' })} ${ltr(formatTime(new Date(UNTIL), { locale: 'en', timeZone: 'Asia/Jerusalem' }))}`;
    expect(screen.getByTestId('toast-text').props.children).toBe(fill(en.toastPostponedTo, { when }));
    expect(act_).not.toHaveBeenCalled();
    await act(async () => { await flushPendingCommits(); });
    await waitFor(() => expect(act_).toHaveBeenCalledTimes(1));
    expect(act_.mock.calls[0]![1]).toBe('postpone');
    expect(act_.mock.calls[0]![2]).toMatchObject({ postponedUntil: UNTIL });
  });

  it('«استرجاع» keeps it where it was: nothing is sent', async () => {
    const act_ = sent();
    await show();
    await fireEvent.press(screen.getByTestId('do-postpone'));
    await waitFor(() => expect(screen.queryByTestId('toast-undo-button')).not.toBeNull());
    await fireEvent.press(screen.getByTestId('toast-undo-button'));
    await act(async () => { await flushPendingCommits(); });
    expect(act_).not.toHaveBeenCalled();
  });
});

describe('with no signal', () => {
  // As in Details (CX3.5): a press that cannot be sent is not held out of sight.
  it('is not held in the window and offers no «استرجاع»', async () => {
    onlineManager.setOnline(false);
    sent();
    await show();
    await fireEvent.press(screen.getByTestId('do-complete'));
    expect(pendingCommitCount()).toBe(0);
    expect(screen.queryByTestId('toast-undo')).toBeNull();
  });
});
