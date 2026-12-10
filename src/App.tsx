import React, { useCallback, useEffect, useState } from 'react';
import { Lock, FolderLock, ShieldCheck, LogOut, Menu, X } from 'lucide-react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from './lib/firebase.ts';
import {
  ApiError,
  fetchCurrentSession,
  getMemoryAuthToken,
  listDocuments,
  signOutAll,
  type DocumentItem,
  type SessionUser,
} from './lib/api.ts';
import { AuthScreen } from './components/AuthScreen.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { DocumentDetailView } from './components/DocumentDetailView.tsx';
import { AuditTrailView } from './components/AuditTrailView.tsx';

type ActiveRoute =
  | { view: 'vault' }
  | { view: 'document'; docId: string }
  | { view: 'audit' };

export default function App() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [route, setRoute] = useState<ActiveRoute>({ view: 'vault' });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [ownedDocs, setOwnedDocs] = useState<DocumentItem[]>([]);
  const [sharedDocs, setSharedDocs] = useState<DocumentItem[]>([]);
  const [docsLoading, setDocsLoading] = useState(false);
  const [docsError, setDocsError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!active) return;
      if (firebaseUser || getMemoryAuthToken()) {
        const sessionUser = await fetchCurrentSession();
        if (active) {
          setUser(sessionUser);
          setAuthReady(true);
        }
      } else {
        setUser(null);
        setAuthReady(true);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const loadDocuments = useCallback(async () => {
    if (!user) return;
    setDocsLoading(true);
    setDocsError(null);
    try {
      const data = await listDocuments();
      setOwnedDocs(data.owned);
      setSharedDocs(data.shared);
    } catch (err) {
      setDocsError(
        err instanceof ApiError ? err.message : 'Unable to load documents.',
      );
    } finally {
      setDocsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      void loadDocuments();
    } else {
      setOwnedDocs([]);
      setSharedDocs([]);
    }
  }, [user, loadDocuments]);

  async function handleSignOut() {
    await signOutAll();
    setUser(null);
    setRoute({ view: 'vault' });
    setMobileNavOpen(false);
  }

  function navigateTo(next: ActiveRoute) {
    setRoute(next);
    setMobileNavOpen(false);
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <p className="text-sm text-slate-500">Loading TrustVault…</p>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        onAuthenticated={(authenticatedUser) => {
          setUser(authenticatedUser);
          setRoute({ view: 'vault' });
        }}
      />
    );
  }

  const breadcrumbLabel =
    route.view === 'vault'
      ? 'Documents'
      : route.view === 'audit'
        ? 'Audit Trail'
        : 'Document Details';

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Sidebar (248px) */}
      <aside className="hidden md:flex md:flex-col md:w-64 bg-white border-r border-slate-200 shrink-0">
        <div className="h-16 px-6 flex items-center border-b border-slate-200">
          <button
            type="button"
            onClick={() => navigateTo({ view: 'vault' })}
            className="flex items-center gap-2.5 text-base font-semibold tracking-tight text-slate-900 whitespace-nowrap"
          >
            <Lock className="w-4 h-4 text-blue-700" aria-hidden="true" />
            <span>TrustVault</span>
          </button>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1" aria-label="Vault navigation">
          <button
            type="button"
            onClick={() => navigateTo({ view: 'vault' })}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
              route.view === 'vault' || route.view === 'document'
                ? 'bg-slate-100 text-slate-900'
                : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            <FolderLock className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Documents</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo({ view: 'audit' })}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
              route.view === 'audit'
                ? 'bg-slate-100 text-slate-900'
                : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Audit Trail</span>
          </button>
        </nav>

        <div className="p-4 border-t border-slate-200">
          <div className="px-2 pb-3">
            <p className="text-sm font-medium text-slate-900 truncate">
              {user.name ?? user.email}
            </p>
            <p className="text-xs text-slate-500 truncate">
              {user.email} · {user.role === 'ADMIN' ? 'Admin' : 'User'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full inline-flex items-center gap-2 px-2.5 py-2 rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors whitespace-nowrap"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 md:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-64 max-w-[80vw] bg-white h-full flex flex-col border-r border-slate-200 z-50">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200">
              <span className="flex items-center gap-2 text-base font-semibold text-slate-900">
                <Lock className="w-4 h-4 text-blue-700" aria-hidden="true" />
                <span>TrustVault</span>
              </span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation menu"
                className="p-2 text-slate-500 hover:text-slate-900"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1" aria-label="Mobile vault navigation">
              <button
                type="button"
                onClick={() => navigateTo({ view: 'vault' })}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium ${
                  route.view === 'vault' || route.view === 'document'
                    ? 'bg-slate-100 text-slate-900'
                    : 'text-slate-600'
                }`}
              >
                <FolderLock className="w-4 h-4" aria-hidden="true" />
                <span>Documents</span>
              </button>
              <button
                type="button"
                onClick={() => navigateTo({ view: 'audit' })}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium ${
                  route.view === 'audit'
                    ? 'bg-slate-100 text-slate-900'
                    : 'text-slate-600'
                }`}
              >
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                <span>Audit Trail</span>
              </button>
            </nav>
            <div className="p-4 border-t border-slate-200">
              <p className="text-xs text-slate-500 truncate mb-2">
                {user.email} · {user.role === 'ADMIN' ? 'Admin' : 'User'}
              </p>
              <button
                type="button"
                onClick={handleSignOut}
                className="w-full inline-flex items-center gap-2 px-2.5 py-2 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-100"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
                <span>Sign out</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 md:h-16 bg-white border-b border-slate-200 px-4 md:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="md:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-400">Vault</span>
              <span className="text-slate-300" aria-hidden="true">/</span>
              <h1 className="font-semibold text-slate-900 truncate">{breadcrumbLabel}</h1>
            </div>
          </div>

          <div className="text-xs text-slate-500 whitespace-nowrap shrink-0 hidden sm:block">
            {user.email} · {user.role === 'ADMIN' ? 'Admin' : 'User'}
          </div>
        </header>

        <main className="flex-1 px-4 py-6 md:px-8 md:py-8 max-w-6xl w-full mx-auto">
          {route.view === 'vault' && (
            <DashboardView
              currentUser={user}
              owned={ownedDocs}
              shared={sharedDocs}
              loading={docsLoading}
              error={docsError}
              onRefresh={loadDocuments}
              onSelectDocument={(docId) => navigateTo({ view: 'document', docId })}
            />
          )}

          {route.view === 'document' && (
            <DocumentDetailView
              docId={route.docId}
              currentUser={user}
              onBack={() => navigateTo({ view: 'vault' })}
              onDocumentDeleted={async () => {
                navigateTo({ view: 'vault' });
                await loadDocuments();
              }}
            />
          )}

          {route.view === 'audit' && <AuditTrailView />}
        </main>
      </div>
    </div>
  );
}
