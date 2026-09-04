'use client';

import Image from 'next/image';
import { useActionState, useRef, useState } from 'react';
import { signInAction, type SignInFormState } from '@/app/login/actions';
import { DEMO_ACCOUNTS } from '@/lib/demo-credentials';

const initialState: SignInFormState = { error: null };

export function LoginForm() {
  const [state, formAction, pending] = useActionState(signInAction, initialState);
  const [showPassword, setShowPassword] = useState(false);
  const [selectedAccount, setSelectedAccount] = useState(0);
  const [demoOpen, setDemoOpen] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  function autofillDemo(index: number) {
    const account = DEMO_ACCOUNTS[index];
    setSelectedAccount(index);
    if (emailRef.current) emailRef.current.value = account.email;
    if (passwordRef.current) passwordRef.current.value = account.password;
    emailRef.current?.focus();
  }

  return (
    <main className="relative w-full max-w-[404px] rounded-[22px] border border-accent/[0.14] bg-gradient-to-b from-surface to-bg-2 px-9 pt-11 pb-8 card-shadow">
      <div className="mb-1 flex flex-col items-center">
        {/* Cobro's supplied lockup. `brand-logo` inverts it on dark only. */}
        <h1 className="flex justify-center">
          <Image
            src="/Asset1.png"
            alt="Cobro Concrete IMS - Inventory Management Systems"
            width={264}
            height={111}
            priority
            className="brand-logo h-[74px] w-auto"
          />
        </h1>
      </div>
      <p className="mb-6 text-center text-[0.92rem] text-text-muted">Sign in to manage your inventory.</p>

      {/*
        Collapsed by default. The demo credentials are a testing aid, not
        part of signing in, and open they took up more of the card than the
        form itself - the first thing a real user saw was four role chips
        and two code blocks. Closed, it is one line that says what it is;
        the roles and credentials are one tap away for anyone testing RBAC.

        A plain button + conditional render rather than <details>: the roles
        inside are real buttons that fill the form (autofillDemo), and
        nesting interactive content in a <summary> makes for awkward
        keyboard and screen-reader behaviour.
      */}
      <div className="mb-5 rounded-xl border border-accent/[0.14] bg-surface-2">
        <button
          type="button"
          onClick={() => setDemoOpen((v) => !v)}
          aria-expanded={demoOpen}
          aria-controls="demo-accounts"
          className="flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-left transition-colors hover:bg-neutral-soft"
        >
          <span className="text-[0.72rem] font-semibold uppercase tracking-[0.06em] text-text-faint">
            Demo accounts - pick a role to test RBAC
          </span>
          <span
            aria-hidden="true"
            className={`flex-none text-text-faint transition-transform duration-200 ${demoOpen ? 'rotate-180' : ''}`}
          >
            <ChevronIcon />
          </span>
        </button>

        {demoOpen && (
          <div id="demo-accounts" className="flex flex-col gap-2.5 border-t border-accent/[0.14] px-3.5 py-3">
            <div className="flex flex-wrap gap-1.5">
              {DEMO_ACCOUNTS.map((account, i) => (
                <button
                  key={account.email}
                  type="button"
                  onClick={() => autofillDemo(i)}
                  className={`rounded-full border px-2.5 py-1 text-[0.74rem] font-semibold transition-colors ${
                    selectedAccount === i
                      ? 'border-accent bg-accent/15 text-accent-strong'
                      : 'border-accent/20 text-text-muted hover:border-accent/40 hover:text-text'
                  }`}
                >
                  {account.roleLabel}
                </button>
              ))}
            </div>
            <div className="flex items-baseline justify-between gap-3 text-[0.82rem] text-text-muted">
              <span>Email</span>
              <code className="rounded bg-surface-3 px-1.5 py-0.5 font-mono-brand text-[0.76rem] text-text">
                {DEMO_ACCOUNTS[selectedAccount].email}
              </code>
            </div>
            <div className="flex items-baseline justify-between gap-3 text-[0.82rem] text-text-muted">
              <span>Password</span>
              <code className="rounded bg-surface-3 px-1.5 py-0.5 font-mono-brand text-[0.76rem] text-text">
                {DEMO_ACCOUNTS[selectedAccount].password}
              </code>
            </div>
          </div>
        )}
      </div>

      {state.error && (
        <div
          role="alert"
          className="mb-4 rounded-[10px] border border-danger/40 bg-danger/10 px-3 py-2.5 text-[0.84rem] text-danger-text"
        >
          {state.error}
        </div>
      )}

      <form action={formAction} className="flex flex-col gap-[17px]">
        <label className="flex flex-col gap-2">
          <span className="text-[0.8rem] font-semibold text-text-muted">Email address</span>
          <input
            ref={emailRef}
            type="email"
            name="email"
            placeholder="you@cobroconcrete.co.za"
            autoComplete="email"
            required
            className="w-full rounded-xl border border-accent/[0.14] bg-surface-2 px-3.5 py-3 text-[0.95rem] text-text placeholder:text-text-faint focus:border-accent focus:bg-surface-3 focus:outline-none focus:ring-[3px] focus:ring-accent/[0.18]"
          />
        </label>

        <label className="flex flex-col gap-2">
          <span className="flex items-baseline justify-between gap-3">
            <span className="text-[0.8rem] font-semibold text-text-muted">Password</span>
            <a href="#" className="text-[0.8rem] text-text-faint hover:text-accent-strong">
              Forgot password?
            </a>
          </span>
          <span className="relative flex">
            <input
              ref={passwordRef}
              type={showPassword ? 'text' : 'password'}
              name="password"
              placeholder="Enter your password"
              autoComplete="current-password"
              required
              className="w-full rounded-xl border border-accent/[0.14] bg-surface-2 px-3.5 py-3 pr-11 text-[0.95rem] text-text placeholder:text-text-faint focus:border-accent focus:bg-surface-3 focus:outline-none focus:ring-[3px] focus:ring-accent/[0.18]"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute top-1/2 right-1.5 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-text-faint hover:bg-neutral-soft hover:text-text-muted"
            >
              {showPassword ? <EyeOffIcon /> : <EyeIcon />}
            </button>
          </span>
        </label>

        <label className="mt-0.5 flex items-center gap-2.5 text-[0.85rem] text-text-muted">
          <input type="checkbox" name="remember" className="h-4 w-4 accent-accent" />
          <span>Keep me signed in</span>
        </label>

        <button
          type="submit"
          disabled={pending}
          className="mt-1 flex items-center justify-center gap-2 rounded-[13px] bg-accent px-5 py-3.5 font-body text-[0.95rem] font-bold text-ink transition-colors hover:bg-accent-hover active:bg-accent-active disabled:opacity-90"
        >
          {pending ? 'Signing in…' : 'Sign In'}
        </button>
      </form>

      <p className="mt-6 text-center text-[0.86rem] text-text-faint">
        Need access? <a href="#" className="font-semibold text-accent-strong hover:underline">Contact your administrator</a>
      </p>
    </main>
  );
}

function ChevronIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function EyeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]">
      <path d="M1.5 12S5 5 12 5s10.5 7 10.5 7-3.5 7-10.5 7S1.5 12 1.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]">
      <path d="M3 3l18 18" />
      <path d="M10.6 5.2A10.9 10.9 0 0 1 12 5c7 0 10.5 7 10.5 7a13.6 13.6 0 0 1-3.1 3.9M6.6 6.6C3.4 8.7 1.5 12 1.5 12s3.5 7 10.5 7a10.4 10.4 0 0 0 4.4-.9" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </svg>
  );
}
