import React, { useRef } from 'react';
import { Pressable, Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { afterEach, expect, it, jest } from '@jest/globals';
import { AppProvider, useApp } from '../AppContext';

/**
 * Review of #904: a screen closes its own toast by the id `toast` returned
 * (a held write that was sent takes its undo away). The id was `Date.now()`,
 * so two toasts in the same millisecond shared it, and closing the first
 * closed the second, which was someone else's.
 */
function Probe() {
  const { s, actions } = useApp();
  const first = useRef<number | null>(null);
  return (
    <>
      <Text testID="toast">{s.toast?.text ?? ''}</Text>
      <Pressable testID="two" onPress={() => {
        first.current = actions.toast('first');
        actions.toast('second');
      }} />
      <Pressable testID="close-first" onPress={() => { if (first.current !== null) actions.dismissToast(first.current); }} />
    </>
  );
}

afterEach(() => { jest.restoreAllMocks(); });

it('closing a toast by its id never closes a later one shown in the same millisecond', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(1_765_000_000_000);
  await render(<AppProvider><Probe /></AppProvider>);
  await fireEvent.press(screen.getByTestId('two'));
  expect(screen.getByTestId('toast')).toHaveTextContent('second');
  await fireEvent.press(screen.getByTestId('close-first'));
  expect(screen.getByTestId('toast')).toHaveTextContent('second');
});
