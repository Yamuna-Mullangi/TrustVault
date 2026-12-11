import React, { useEffect, useState } from 'react';
import { LockKeyhole, ArrowLeft, ArrowRight, ShieldCheck } from 'lucide-react';
import { vaultArtworkUrl } from '../lib/vaultArtwork.ts';
import { logOut, signInWithGoogle } from '../lib/firebase.ts';
import {
  ApiError,
  fetchCurrentSession,
  loginWithCredentials,
  registerWithCredentials,
  type SessionUser,
} from '../lib/api.ts';

interface AuthScreenProps {
  initialMode?: 'login' | 'signup';
  onModeChange?: (mode: 'login' | 'signup') => void;
  onBackHome?: () => void;
  onAuthenticated: (user: SessionUser) => void;
}

export function AuthScreen({
  initialMode = 'login',
  onModeChange,
  onBackHome,
  onAuthenticated,
}: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'signup'>(initialMode);

  useEffect(() => {
    setMode(initialMode);
    setError(null);
  }, [initialMode]);

  function selectMode(nextMode: 'login' | 'signup') {
    setMode(nextMode);
    setError(null);
    onModeChange?.(nextMode);
  }
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!email.trim() || !password) {
      setError('Please enter your email address and password.');
      return;
    }

    if (mode === 'signup' && password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    setSubmitting(true);
    try {
      const user =
        mode === 'signup'
          ? await registerWithCredentials({
              name: name.trim(),
              email: email.trim(),
              password,
            })
          : await loginWithCredentials({
              email: email.trim(),
              password,
            });
      onAuthenticated(user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to complete authentication. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleGoogleSignIn() {
    setError(null);
    setGoogleSubmitting(true);
    try {
      await signInWithGoogle();
      const sessionUser = await fetchCurrentSession({ propagateErrors: true });
      if (!sessionUser) {
        await logOut().catch(() => {});
        setError('Could not initialize your vault session after Google sign-in.');
        return;
      }
      onAuthenticated(sessionUser);
    } catch (err) {
      await logOut().catch(() => {});
      if (err instanceof ApiError) {
        setError(err.message);
      } else if (err instanceof Error && err.message.includes('popup-closed-by-user')) {
        setError('Sign-in popup was closed before completing.');
      } else if (err instanceof Error && err.message.includes('unauthorized-domain')) {
        setError(
          'This domain is not authorized in Firebase Auth. Open the app at http://localhost:3000 or add this domain under Firebase Console -> Authentication -> Settings -> Authorized domains.',
        );
      } else if (err instanceof Error && err.message.includes('operation-not-allowed')) {
        setError(
          'Google Sign-In is not enabled in Firebase Console. Enable Google under Authentication -> Sign-in method.',
        );
      } else if (err instanceof Error && err.message.includes('invalid-api-key')) {
        setError(
          'Firebase Web API key is invalid or misconfigured in firebase-applet-config.json.',
        );
      } else if (err instanceof Error && err.message.includes('popup-blocked')) {
        setError('Sign-in popup was blocked by your browser. Please allow popups and try again.');
      } else {
        setError('Google sign-in failed. Please try again or use email credentials.');
      }
    } finally {
      setGoogleSubmitting(false);
    }
  }

  return (
    <div className="vault-auth">
      <section className="vault-auth-visual">
        <img src={vaultArtworkUrl} alt="" fetchPriority="high" />
        <div className="vault-brand vault-auth-brand">
          <a
            href="/"
            className="vault-auth-home-link"
            onClick={(event) => {
              if (onBackHome) {
                event.preventDefault();
                onBackHome();
              }
            }}
          >
            <span className="vault-brand-mark"><LockKeyhole size={19} /></span>
            <span>TrustVault</span>
          </a>
        </div>
        <div className="vault-auth-story">
          <h1>Control who can access your files.</h1>
          <p>Share confidential documents, revoke access when it changes, and review who did what in the audit trail.</p>
        </div>
        <div className="vault-auth-foot"><ShieldCheck size={17} /> Private by default</div>
      </section>
      <main className="vault-auth-main">
        <div className="vault-auth-card">
          {onBackHome && (
            <button
              type="button"
              onClick={onBackHome}
              className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Back to homepage</span>
            </button>
          )}
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg" role="tablist" aria-label="Authentication mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => selectMode('login')}
              className={`flex-1 py-2 px-3 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'login'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              onClick={() => selectMode('signup')}
              className={`flex-1 py-2 px-3 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'signup'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Create account
            </button>
          </div>

          <div className="mt-6">
            <h2 className="text-xl font-semibold text-slate-900">
              {mode === 'login' ? 'Sign in to TrustVault' : 'Create your vault account'}
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              {mode === 'login'
                ? 'Welcome back. Sign in to access your workspace.'
                : 'Get a private workspace for your documents.'}
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-5 px-3.5 py-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
            {mode === 'signup' && (
              <div>
                <label htmlFor="auth-name" className="block text-sm font-medium text-slate-700">
                  Full name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Morgan"
                  className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#38705c] focus:outline-none focus:ring-2 focus:ring-[#38705c33]"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-sm font-medium text-slate-700">
                Email address
              </label>
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#38705c] focus:outline-none focus:ring-2 focus:ring-[#38705c33]"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-sm font-medium text-slate-700">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'signup' ? 'Minimum 8 characters' : 'Enter password'}
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#38705c] focus:outline-none focus:ring-2 focus:ring-[#38705c33]"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || googleSubmitting}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#275847] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#183b30] disabled:opacity-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38705c] whitespace-nowrap"
            >
              <span>
                {submitting
                  ? mode === 'signup'
                    ? 'Creating account...'
                    : 'Signing in...'
                  : mode === 'signup'
                    ? 'Create account'
                    : 'Sign in'}
              </span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </form>

          <div className="relative my-6">
            <div className="absolute inset-0 flex items-center" aria-hidden="true">
              <div className="w-full border-t border-slate-200" />
            </div>
            <div className="relative flex justify-center text-xs">
              <span className="bg-white px-3 text-slate-500">or continue with</span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={submitting || googleSubmitting}
            className="w-full inline-flex items-center justify-center gap-2.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38705c] whitespace-nowrap"
          >
            <span>{googleSubmitting ? 'Connecting to Google...' : 'Continue with Google'}</span>
          </button>
        </div>
      </main>
    </div>
  );
}
