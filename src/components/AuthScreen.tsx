import React, { useState } from 'react';
import { Lock, ArrowRight } from 'lucide-react';
import { logOut, signInWithGoogle } from '../lib/firebase.ts';
import {
  ApiError,
  fetchCurrentSession,
  loginWithCredentials,
  registerWithCredentials,
  type SessionUser,
} from '../lib/api.ts';

interface AuthScreenProps {
  onAuthenticated: (user: SessionUser) => void;
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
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
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Left architectural overview panel */}
      <div className="lg:w-[46%] bg-slate-900 text-slate-100 px-8 py-12 lg:px-14 lg:py-16 flex flex-col justify-between">
        <div>
          <div className="flex items-center gap-2.5 text-white font-semibold tracking-tight text-lg">
            <Lock className="w-5 h-5 text-blue-400" aria-hidden="true" />
            <span>TrustVault</span>
          </div>

          <div className="mt-14 max-w-md">
            <h1 className="text-3xl lg:text-4xl font-semibold tracking-tight text-white leading-tight [text-wrap:balance]">
              Controlled document access, backed by a verifiable audit trail.
            </h1>
            <p className="mt-4 text-sm lg:text-base text-slate-300 leading-relaxed">
              Store sensitive files in PostgreSQL, enforce view and download permissions on every server request, and revoke recipient access immediately.
            </p>
          </div>
        </div>

        <div className="mt-12 pt-8 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-6 text-sm">
          <div>
            <p className="font-medium text-white">Server-enforced</p>
            <p className="mt-1 text-slate-400 text-xs leading-relaxed">
              Every metadata and file byte request verifies ownership or active shares.
            </p>
          </div>
          <div>
            <p className="font-medium text-white">Instant revocation</p>
            <p className="mt-1 text-slate-400 text-xs leading-relaxed">
              Revoked shares immediately return not found with zero cached copies.
            </p>
          </div>
          <div>
            <p className="font-medium text-white">Hash-chained logs</p>
            <p className="mt-1 text-slate-400 text-xs leading-relaxed">
              Every action is written transactionally with SHA-256 chain verification.
            </p>
          </div>
        </div>
      </div>

      {/* Right authentication workspace */}
      <main className="flex-1 flex items-center justify-center px-6 py-12 lg:px-14">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg" role="tablist" aria-label="Authentication mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => {
                setMode('login');
                setError(null);
              }}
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
              onClick={() => {
                setMode('signup');
                setError(null);
              }}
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
                ? 'Use your email credentials or Google account to access your documents.'
                : 'Accounts start with standard user access and bcrypt-hashed credentials.'}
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
                  className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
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
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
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
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || googleSubmitting}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap"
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
            className="w-full inline-flex items-center justify-center gap-2.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap"
          >
            <span>{googleSubmitting ? 'Connecting to Google...' : 'Continue with Google'}</span>
          </button>
        </div>
      </main>
    </div>
  );
}
