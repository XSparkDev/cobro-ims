'use client';

import { useSyncExternalStore } from 'react';

/**
 * Can this browser actually open a camera at all?
 *
 * Browsers only expose `navigator.mediaDevices` in a SECURE CONTEXT -
 * https, or localhost. Open the app over a plain-http LAN address (the
 * usual way of testing on a phone: http://192.168.x.x:3000) and the camera
 * API is not merely blocked, it is absent, so every capture attempt fails
 * before it starts.
 *
 * That matters here because of what the UI did with it: the scan panel's
 * primary button opened the camera dialog, which then immediately rendered
 * its "camera unavailable" state. From the floor that reads as a dead
 * button - a tap, a flash of something, and no scan - rather than as a
 * connection problem. Knowing the answer up front lets the button do the
 * thing that DOES work (focus the code field) and say why.
 *
 * `useSyncExternalStore` with a no-op subscribe: the value never changes
 * within a page load, but it must not be read during the server render, and
 * this is how the rest of the app (theme-toggle, use-is-mobile) already
 * bridges that gap without a setState-in-effect.
 */
function subscribe() {
  return () => {};
}

function getSnapshot() {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

function getServerSnapshot() {
  return false;
}

export function useCameraAvailable(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
