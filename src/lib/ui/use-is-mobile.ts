'use client';

import { useSyncExternalStore } from 'react';

/**
 * Is this a phone-sized screen?
 *
 * Read through `useSyncExternalStore` for the same reason the theme toggle
 * is (see components/theme-toggle.tsx): the server has no viewport, so it
 * must render the desktop answer and let React swap in the real one right
 * after hydration, rather than an effect that sets state and trips the
 * "no setState in an effect" rule on the way.
 *
 * 992px - deliberately the SAME breakpoint the sidebar uses to become a
 * drawer (see dashboard/layout.tsx and the `min-[992px]:` variants there).
 *
 * It was 767.98px, which was wrong in practice: plenty of real phones
 * report a viewport wider than 768 (large handsets, and any phone held in
 * landscape), and those devices were getting the desktop modal while their
 * nav was still a hamburger drawer - one screen behaving as "mobile" and
 * "desktop" at the same time. One number for "this is a small screen",
 * used everywhere, is the only way those two can't disagree.
 */
const MOBILE_QUERY = '(max-width: 991.98px)';

function subscribe(onStoreChange: () => void) {
  const mql = window.matchMedia(MOBILE_QUERY);
  mql.addEventListener('change', onStoreChange);
  return () => mql.removeEventListener('change', onStoreChange);
}

function getSnapshot() {
  return window.matchMedia(MOBILE_QUERY).matches;
}

function getServerSnapshot() {
  return false;
}

export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
