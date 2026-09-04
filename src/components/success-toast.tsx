'use client';

import { useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/**
 * The one "that worked" confirmation for the whole app.
 *
 * Every successful action - a hold placed, a request lodged, stock
 * released, a movement posted - calls `showSuccessToast`, rather than each
 * screen inventing its own confirmation, which is how the app ended up with
 * a bright-green banner in one place and a plain grey line in another for
 * the same class of event.
 *
 * IMPERATIVE, not a component the caller renders, and that is the whole
 * point of it. A toast rendered by the component that triggered the action
 * dies with that component - which is exactly what happened when releasing
 * the last of a hold: `ReservedCell` renders a plain "0" (no panel, no
 * toast) the moment its figure reaches zero, so the confirmation for the
 * release unmounted in the same tick it was created and nothing was ever
 * shown. Owning its own root on document.body means the message outlives
 * whatever asked for it.
 *
 * One host, reused: a fresh React root per toast would leak a container
 * per confirmation, and back-to-back actions would stack overlapping
 * toasts rather than the later one replacing the earlier.
 *
 * Deliberately quiet: the soft green tokens (--success-soft-* in
 * globals.css) sit below the accent in visual weight, because a
 * confirmation is the end of an interaction, not a call to act. Short copy
 * only - name what succeeded ("12 ton reserved successfully.") and stop.
 */
let host: HTMLDivElement | null = null;
let root: Root | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

export function showSuccessToast(message: string, durationMs = 3400) {
  if (typeof document === 'undefined') return;

  if (!host) {
    host = document.createElement('div');
    host.setAttribute('data-success-toast-host', '');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  if (hideTimer) clearTimeout(hideTimer);

  // `key` on the message so a second toast re-runs the entrance transition
  // instead of silently swapping the text of one already sitting there.
  root?.render(<Toast key={message + Date.now()} message={message} />);
  hideTimer = setTimeout(() => {
    root?.render(null);
    hideTimer = null;
  }, durationMs);
}

function Toast({ message }: { message: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);

  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 top-6 z-[90] flex justify-center px-4">
      <div
        className={`pointer-events-auto flex max-w-md items-start gap-3 rounded-xl border border-success-soft-border bg-success-soft-bg px-5 py-3.5 text-[0.86rem] font-medium text-success-soft-text shadow-[0_16px_40px_-8px_rgba(0,0,0,0.35)] transition-all duration-200 ease-out ${
          shown ? 'translate-y-0 opacity-100' : '-translate-y-4 opacity-0'
        }`}
      >
        <span className="mt-0.5 flex-none opacity-80">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-4 w-4"
          >
            <path d="M20 6 9 17l-5-5" />
          </svg>
        </span>
        <span>{message}</span>
      </div>
    </div>
  );
}
