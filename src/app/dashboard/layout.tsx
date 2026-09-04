import Image from 'next/image';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth';
import { isUsingMockData, roleRepository } from '@/lib/data';
import { hasPermission } from '@/lib/permissions';
import { signOutAction } from '@/app/dashboard/actions';
import { NavLink } from '@/app/dashboard/nav-link';
import { ThemeToggle } from '@/components/theme-toggle';

/**
 * `adminOnly` items are gated on `manage_catalogue` - the same permission
 * their own pages re-check server-side (labels/page.tsx, products/page.tsx),
 * so hiding the link here is a convenience, not the actual enforcement; a
 * non-admin who guesses the URL still gets redirected there, not a page
 * that half-works.
 *
 * Product labels sits directly under Product catalogue because it only
 * makes sense as its continuation - you pick a product there, you print its
 * codes here - and the two share the same admin gate, so they appear and
 * disappear together as one pair rather than leaving a lone orphan link.
 */
const NAV_ITEMS = [
  { href: '/dashboard', label: 'Overview', adminOnly: false },
  { href: '/dashboard/products', label: 'Product catalogue', adminOnly: true },
  { href: '/dashboard/labels', label: 'Product labels', adminOnly: true },
  { href: '/dashboard/bom', label: 'Bill of materials', adminOnly: false },
  { href: '/dashboard/purchase-orders', label: 'Purchase orders', adminOnly: false },
  { href: '/dashboard/receiving', label: 'Goods receiving', adminOnly: false },
  { href: '/dashboard/suppliers', label: 'Suppliers', adminOnly: false },
  { href: '/dashboard/transfers', label: 'Transfers', adminOnly: false },
  { href: '/dashboard/adjustments', label: 'Write-offs & adjustments', adminOnly: false },
  { href: '/dashboard/sales', label: 'Requisitions', adminOnly: false },
  { href: '/dashboard/customers', label: 'Departments', adminOnly: false },
  { href: '/dashboard/reports', label: 'Dashboards & reports', adminOnly: false },
  { href: '/dashboard/scan', label: 'Barcode / QR scan', adminOnly: false },
  { href: '/dashboard/audit-log', label: 'Audit log', adminOnly: false },
  { href: '/dashboard/security', label: 'Security (2FA)', adminOnly: false },
];

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect('/login');
  const role = await roleRepository.getById(session.roleId);
  const canManageCatalogue = await hasPermission(session, 'manage_catalogue');
  const visibleNavItems = NAV_ITEMS.filter((item) => !item.adminOnly || canManageCatalogue);

  return (
    /*
      `flex-1`, not `min-h-screen`: the body is a flex column holding this
      shell and the version footer (see components/version-badge.tsx), so
      claiming a full viewport height here would push the footer below the
      fold on every page. Stretching to fill whatever is left instead keeps
      the sidebar full-height and the footer on screen.
    */
    <div className="flex flex-1">
      {/* CSS-only mobile nav toggle - no client JS needed to open/close the drawer. */}
      <input type="checkbox" id="mobile-nav-toggle" className="peer/nav hidden" />

      <aside
        className="no-print fixed inset-y-0 left-0 z-40 flex w-72 -translate-x-full flex-col gap-6 overflow-y-auto border-r border-accent/[0.14] bg-surface px-4 py-6 transition-transform duration-200 ease-out peer-checked/nav:translate-x-0 min-[992px]:static min-[992px]:z-auto min-[992px]:w-60 min-[992px]:translate-x-0"
      >
        <div className="flex items-center justify-between px-1 min-[992px]:px-0">
          {/*
            `brand-logo` handles the theme flip (Cobro's artwork ships black on
            transparent, so it's inverted on dark and left alone on light) —
            see globals.css. `w-auto` keeps the supplied 264x111 aspect ratio
            rather than squashing the lockup.
          */}
          <Link href="/dashboard" className="flex items-center">
            <Image
              src="/Asset1.png"
              alt="Cobro Concrete IMS"
              width={264}
              height={111}
              priority
              className="brand-logo h-11 w-auto"
            />
          </Link>
          {/*
            Close control lives inside the drawer itself, which sits above the backdrop
            (z-40 vs z-30), so it stays clickable while the drawer is open — without any
            element floating over the page content when the drawer is closed.
          */}
          <label
            htmlFor="mobile-nav-toggle"
            aria-label="Close navigation"
            className="-mr-1 flex h-9 w-9 flex-none items-center justify-center rounded-lg text-text-muted hover:bg-neutral-soft hover:text-accent-strong min-[992px]:hidden"
          >
            ✕
          </label>
        </div>

        {/*
          Full label, not an icon alone: an icon-only switch up here read as
          near-invisible (a faint 25%-opacity border on a 36px square) and
          nobody found it without being told where to look. A solid border
          and the word "Light"/"Dark" spelled out fixes that at a glance, and
          it sits right under the logo - above the 15-item nav list, not
          below it - so it's never a scroll away on a laptop screen. Shown in
          the mobile drawer too (this whole aside renders there as well),
          alongside the icon-only copy in the mobile header for one-tap access
          without opening the drawer first.
        */}
        <ThemeToggle className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-accent/50 bg-surface-2 px-3 py-2.5 text-[0.86rem] font-bold text-accent-strong transition-colors hover:border-accent hover:bg-accent/10" />

        <nav className="flex flex-1 flex-col gap-0.5">
          {visibleNavItems.map((item) => (
            <NavLink key={item.href} href={item.href}>
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="flex flex-col gap-2 border-t border-accent/[0.14] pt-4">
          <div className="flex flex-col px-1">
            <span className="text-[0.8rem] text-text-muted">{session.fullName}</span>
            <span className="text-[0.7rem] font-semibold uppercase tracking-wide text-accent-strong">
              {role?.description ?? role?.name ?? 'Unknown role'}
            </span>
          </div>
          <form action={signOutAction}>
            <button type="submit" className="px-1 text-left text-[0.8rem] text-text-faint hover:text-accent-strong">
              Sign out
            </button>
          </form>
        </div>
      </aside>

      {/*
        Backdrop — tapping anywhere on it closes the drawer (it's a label for the same
        checkbox, so a click toggles it).

        The width bound is stacked *onto* the checked variant (`max-[991px]:peer-checked/...`)
        rather than sitting alongside it as a separate `min-[992px]:hidden`. Those two would
        have equal specificity and Tailwind emits the peer-checked rule later, so it would win
        and leave the whole desktop layout dimmed if the drawer was opened narrow and the
        window then widened. Stacking makes "above the breakpoint" unreachable instead.
      */}
      <label
        htmlFor="mobile-nav-toggle"
        aria-hidden="true"
        className="fixed inset-0 z-30 hidden bg-black/70 max-[991px]:peer-checked/nav:block"
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/*
          The ☰ toggle lives in normal flow inside this header — never floating over the page —
          so it can't cover page content. The header is sticky with an opaque background so it
          stays reachable while scrolling without overlapping anything: content scrolls beneath
          it rather than being hidden by it. While the drawer is open the backdrop (z-30) covers
          this header, and the drawer's own ✕ (inside the z-40 aside) is the close control.
        */}
        <header className="no-print sticky top-0 z-20 flex items-center gap-3 border-b border-accent/[0.14] bg-bg px-4 py-3 min-[992px]:hidden">
          <label
            htmlFor="mobile-nav-toggle"
            aria-label="Open navigation"
            className="flex h-9 w-9 flex-none items-center justify-center rounded-lg border border-accent/30 text-text"
          >
            ☰
          </label>
          <Image
            src="/Asset1.png"
            alt="Cobro Concrete IMS"
            width={264}
            height={111}
            className="brand-logo h-8 w-auto"
          />
          {/* On phones the sidebar (and its toggle) is behind the drawer, so the
              theme switch gets its own always-visible spot in the header. */}
          <ThemeToggle className="ml-auto flex h-9 w-9 items-center justify-center rounded-lg border-2 border-accent/50 bg-surface-2 text-accent-strong transition-colors hover:border-accent hover:bg-accent/10 [&>span:last-child]:sr-only" />
        </header>

        {isUsingMockData && (
          <div className="no-print border-b border-accent/30 bg-accent/[0.08] px-4 py-2 text-center text-[0.8rem] text-accent-strong sm:px-6">
            Running on mock data - no Supabase project is connected yet.
          </div>
        )}
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-8">{children}</main>
      </div>
    </div>
  );
}
