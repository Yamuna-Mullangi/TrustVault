/*
 * From Uiverse.io by pharmacist-sabot - https://uiverse.io/pharmacist-sabot/funny-gecko-48
 * MIT License, Copyright (c) pharmacist-sabot (Suradet P150)
 */
import React, { useEffect, useState } from 'react';
import { LockKeyhole, ArrowLeft, ArrowRight, ShieldCheck } from 'lucide-react';
import { CornerButton } from './uiverse/CornerButton.tsx';
import './uiverse/GlitchAuthForm.css';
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
        <div className="tv-glitch-wrapper">
          {onBackHome && (
            <button
              type="button"
              onClick={onBackHome}
              className="mb-3.5 inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-xs font-semibold text-[#315643] hover:text-[#142a21] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#275847]"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Back to homepage</span>
            </button>
          )}

          <div className="tv-glitch-card">
            <div className="tv-glitch-header">
              <div className="tv-glitch-title">
                <LockKeyhole size={14} aria-hidden="true" />
                <span>{mode === 'login' ? 'TRUSTVAULT // SIGN IN' : 'TRUSTVAULT // REGISTER'}</span>
              </div>
              <div className="tv-glitch-dots" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
            </div>

            <div className="tv-glitch-body">
              <div className="tv-glitch-tabs" role="tablist" aria-label="Authentication mode">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  onClick={() => selectMode('login')}
                  className="tv-glitch-tab whitespace-nowrap"
                >
                  Sign in
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'signup'}
                  onClick={() => selectMode('signup')}
                  className="tv-glitch-tab whitespace-nowrap"
                >
                  Create account
                </button>
              </div>

              <div className="mt-5">
                <h2 className="text-xl font-semibold text-[#f8f6ed]">
                  {mode === 'login' ? 'Sign in to TrustVault' : 'Create your vault account'}
                </h2>
                <p className="mt-1 text-sm text-[#cdd8c7]">
                  {mode === 'login'
                    ? 'Welcome back. Sign in to access your workspace.'
                    : 'Get a private workspace for your documents.'}
                </p>
              </div>

              {error && (
                <div role="alert" className="tv-glitch-error">
                  {error}
                </div>
              )}

              <form onSubmit={handleSubmit} className="mt-2" noValidate>
                {mode === 'signup' && (
                  <div className="tv-glitch-group">
                    <input
                      id="auth-name"
                      type="text"
                      autoComplete="name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder=" "
                    />
                    <label htmlFor="auth-name" className="tv-glitch-label" data-text="Full name">
                      Full name
                    </label>
                  </div>
                )}

                <div className="tv-glitch-group">
                  <input
                    id="auth-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder=" "
                  />
                  <label htmlFor="auth-email" className="tv-glitch-label" data-text="Email address">
                    Email address
                  </label>
                </div>

                <div className="tv-glitch-group">
                  <input
                    id="auth-password"
                    type="password"
                    required
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder=" "
                  />
                  <label htmlFor="auth-password" className="tv-glitch-label" data-text="Password">
                    Password
                  </label>
                </div>

                {mode === 'signup' && (
                  <p className="mt-2 text-xs text-[#adc590]">Use at least 8 characters for your password.</p>
                )}

                <button
                  type="submit"
                  disabled={submitting || googleSubmitting}
                  className="tv-glitch-submit whitespace-nowrap disabled:opacity-55 disabled:cursor-not-allowed"
                  data-text={
                    submitting
                      ? mode === 'signup'
                        ? 'CREATING ACCOUNT...'
                        : 'SIGNING IN...'
                      : mode === 'signup'
                        ? 'CREATE ACCOUNT'
                        : 'SIGN IN'
                  }
                >
                  <span className="tv-glitch-btn-text inline-flex items-center justify-center gap-2">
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
                  </span>
                </button>
              </form>

              <div className="relative my-5">
                <div className="absolute inset-0 flex items-center" aria-hidden="true">
                  <div className="w-full border-t border-[rgba(173,197,144,0.26)]" />
                </div>
                <div className="relative flex justify-center text-xs">
                  <span className="bg-[#142a21] px-3 text-[#cdd8c7]">or continue with</span>
                </div>
              </div>

              <CornerButton
                label={googleSubmitting ? 'Connecting to Google...' : 'Continue with Google'}
                ariaLabel="Continue with Google"
                tone="secondary"
                size="compact"
                fullWidth
                disabled={submitting || googleSubmitting}
                onClick={handleGoogleSignIn}
              />
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
