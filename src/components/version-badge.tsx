import { APP_VERSION } from '@/generated/version';

/**
 * The build marker, and the only thing in the app's footer.
 *
 * It used to be a `fixed` badge pinned to the bottom-right corner, floating
 * over whatever happened to be under it - which meant it sat on top of page
 * content on short pages and over the last table row on long ones, and had
 * to be `pointer-events-none` to avoid swallowing clicks it overlapped. A
 * real footer in normal flow gives it somewhere to live instead: it ends the
 * page rather than hovering above it, and nothing has to be defended from it.
 *
 * Deliberately just the version. A footer is a place things accumulate, and
 * this one has one job - "which build am I looking at", useful when
 * comparing what's live against what's on a phone or a colleague's screen.
 *
 * Mounted once in the root layout, so login and dashboard both get it
 * without either having to remember to.
 */
export function VersionBadge() {
  return (
    <footer className="no-print flex flex-none justify-end px-3 py-1.5 select-none">
      <span className="font-mono-brand text-[0.66rem] text-text-faint opacity-60">v{APP_VERSION}</span>
    </footer>
  );
}
