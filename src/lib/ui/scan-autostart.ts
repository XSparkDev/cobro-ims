/**
 * "Open the scan dialog automatically on Overview" — a per-browser
 * preference, stored and read the same way the theme is: one localStorage
 * key, read defensively, exposed through `useSyncExternalStore` so the
 * server render and the client agree (see src/lib/theme.ts and
 * components/theme-toggle.tsx for the same shape).
 *
 * Default is ON: the Overview exists to be scanned from, and a receiving
 * clerk who lands there is almost always there to count something. The
 * checkbox in the dialog is the opt-out for everyone else — someone who
 * opens Overview to read the stock table doesn't want a modal in the way
 * every single time.
 *
 * Stored as an explicit 'off' rather than a boolean so that "nothing stored
 * yet" and "deliberately turned on" are the same state, and the default can
 * never be flipped by a stale value from an older build.
 */

export const SCAN_AUTOSTART_STORAGE_KEY = 'cobro-ims-scan-autostart';

/** Fired after a change so any mounted reader re-reads storage. */
export const SCAN_AUTOSTART_CHANGE_EVENT = 'cobro-ims:scanautostartchange';

/**
 * Whether the dialog should open by itself.
 *
 * Note the failure case: if localStorage is unreadable (private modes throw
 * outright), this returns false rather than falling back to the ON default.
 * A write would fail in that same browser, so ON there would mean a modal
 * that reopens on every visit to Overview with a checkbox that can't
 * remember being unticked — worse than the feature simply not running.
 */
export function scanAutostartEnabled(): boolean {
  try {
    return localStorage.getItem(SCAN_AUTOSTART_STORAGE_KEY) !== 'off';
  } catch {
    return false;
  }
}

/**
 * What the server renders. Always false: the server cannot know the
 * preference, and guessing "on" would mean server-rendering an open dialog
 * that the portal can't produce there anyway (there is no document.body).
 * React swaps in the real client value straight after hydration.
 */
export function scanAutostartServerSnapshot(): boolean {
  return false;
}

export function setScanAutostart(enabled: boolean) {
  try {
    if (enabled) localStorage.removeItem(SCAN_AUTOSTART_STORAGE_KEY);
    else localStorage.setItem(SCAN_AUTOSTART_STORAGE_KEY, 'off');
  } catch {
    // Preference just won't persist — the checkbox still works this session.
  }
  window.dispatchEvent(new Event(SCAN_AUTOSTART_CHANGE_EVENT));
}

export function subscribeScanAutostart(onStoreChange: () => void) {
  window.addEventListener(SCAN_AUTOSTART_CHANGE_EVENT, onStoreChange);
  // Another tab changed it; its write fired no event here.
  window.addEventListener('storage', onStoreChange);
  return () => {
    window.removeEventListener(SCAN_AUTOSTART_CHANGE_EVENT, onStoreChange);
    window.removeEventListener('storage', onStoreChange);
  };
}
