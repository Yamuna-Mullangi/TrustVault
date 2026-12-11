import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronRight, FolderClosed, LayoutDashboard, LockKeyhole, LogOut, Menu,
  Search, ShieldCheck, ShieldHalf, Upload, X,
} from 'lucide-react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from './lib/firebase.ts';
import {
  ApiError, fetchCurrentSession, listDocuments, signOutAll, uploadDocument,
  type DocumentItem, type SessionUser,
} from './lib/api.ts';
import {
  buildWorkspacePath,
  isWorkspacePathname,
  normalizePathname,
  resolveAppRoute,
  type WorkspaceSection,
} from './lib/routes.ts';
import { LandingPage } from './components/LandingPage.tsx';
import { AuthScreen } from './components/AuthScreen.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { DocumentDetailView } from './components/DocumentDetailView.tsx';
import { AuditTrailView } from './components/AuditTrailView.tsx';
import { WorkspaceOverview } from './components/WorkspaceOverview.tsx';
import { AccessReview } from './components/AccessReview.tsx';
import { CircuitLoader } from './components/uiverse/CircuitLoader.tsx';
import { CornerButton } from './components/uiverse/CornerButton.tsx';

const navigation = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'documents', label: 'Documents', icon: FolderClosed },
  { id: 'access', label: 'Access Review', icon: ShieldHalf },
  { id: 'audit', label: 'Audit Trail', icon: ShieldCheck },
] as const;

export default function App() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [pathname, setPathname] = useState(() => normalizePathname(window.location.pathname));
  const [evidenceContext, setEvidenceContext] = useState<{
    id: string;
    filename?: string;
    fromPath: string;
  } | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [owned, setOwned] = useState<DocumentItem[]>([]);
  const [shared, setShared] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [docsError, setDocsError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [notification, setNotification] = useState<{ message: string; error?: boolean } | null>(null);
  const [search, setSearch] = useState('');
  const uploadInput = useRef<HTMLInputElement>(null);
  const searchDialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const requestRevision = useRef(0);
  const userId = user?.id;

  const navigatePath = useCallback(
    (nextRawPath: string, options: { replace?: boolean; state?: unknown } = {}) => {
      const nextPath = normalizePathname(nextRawPath);
      const nextState = options.state ?? null;
      if (normalizePathname(window.location.pathname) !== nextPath) {
        if (options.replace) {
          window.history.replaceState(nextState, '', nextPath);
        } else {
          window.history.pushState(nextState, '', nextPath);
        }
      }
      setPathname(nextPath);
      setMobileNavOpen(false);
      window.scrollTo({ top: 0 });
    },
    [],
  );

  useEffect(() => {
    function handlePopState() {
      setPathname(normalizePathname(window.location.pathname));
      setMobileNavOpen(false);
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async () => {
      const sessionUser = await fetchCurrentSession();
      if (active) {
        setUser(sessionUser);
        setAuthReady(true);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const resolved = resolveAppRoute(pathname, Boolean(user));
  const inWorkspace = resolved.location.page === 'workspace' && Boolean(user);

  useEffect(() => {
    if (!authReady) return;
    if (resolved.canonicalPath && resolved.canonicalPath !== pathname) {
      window.history.replaceState(null, '', resolved.canonicalPath);
      setPathname(resolved.canonicalPath);
    }
  }, [authReady, pathname, resolved.canonicalPath]);

  const loadDocuments = useCallback(async (options?: { background?: boolean }) => {
    if (!userId) return;
    const revision = ++requestRevision.current;
    if (!options?.background) setLoading(true);
    setDocsError(null);
    try {
      const data = await listDocuments();
      if (requestRevision.current !== revision) return;
      setOwned(data.owned);
      setShared(data.shared);
    } catch (error) {
      if (requestRevision.current === revision) {
        if (error instanceof ApiError && error.status === 401) {
          setOwned([]);
          setShared([]);
        }
        setDocsError(error instanceof ApiError ? error.message : 'Unable to load documents.');
      }
    } finally {
      if (requestRevision.current === revision) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    if (!userId) {
      setOwned([]);
      setShared([]);
      return;
    }
    if (!inWorkspace) return;
    void loadDocuments();
    return () => { requestRevision.current += 1; };
  }, [userId, inWorkspace, loadDocuments]);

  function openSearch() {
    setSearch('');
    if (!searchDialog.current?.open) searchDialog.current?.showModal();
    searchInput.current?.focus();
  }

  useEffect(() => {
    if (!userId || !inWorkspace) return;
    function refreshOnFocus() {
      void loadDocuments({ background: true });
    }
    window.addEventListener('focus', refreshOnFocus);
    return () => window.removeEventListener('focus', refreshOnFocus);
  }, [userId, inWorkspace, loadDocuments]);

  useEffect(() => {
    if (!userId || !inWorkspace) return;
    function handleSearchShortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openSearch();
      }
    }
    window.addEventListener('keydown', handleSearchShortcut);
    return () => window.removeEventListener('keydown', handleSearchShortcut);
  }, [userId, inWorkspace]);

  function navigateWorkspace(section: WorkspaceSection, docId?: string) {
    navigatePath(buildWorkspacePath({ section, docId }));
  }

  function openEvidence(id: string, filename: string) {
    setEvidenceContext({ id, filename, fromPath: pathname });
    navigatePath(buildWorkspacePath({ section: 'audit', evidenceId: id }), {
      state: { fromPath: pathname },
    });
  }

  async function handleUpload(file: File) {
    if (uploading) return;
    if (file.size === 0 || file.size > 10 * 1024 * 1024) {
      setNotification({ message: file.size === 0 ? 'Choose a file with content.' : 'Choose a file under 10 MB.', error: true });
      return;
    }
    setNotification(null);
    setUploading(true);
    try {
      const result = await uploadDocument(file);
      navigateWorkspace('documents');
      setNotification({ message: `Uploaded ${result.filename}` });
      await loadDocuments();
    } catch (error) {
      setNotification({ message: error instanceof ApiError ? error.message : 'Unable to upload the document.', error: true });
    } finally {
      setUploading(false);
    }
  }

  async function handleSignOut() {
    await signOutAll();
    setUser(null);
    setNotification(null);
    setEvidenceContext(null);
    navigatePath('/');
  }

  if (!authReady && isWorkspacePathname(pathname)) {
    return (
      <div className="vault-loading" aria-busy="true">
        <CircuitLoader label="Loading TrustVault…" chipText="TrustVault" />
      </div>
    );
  }

  if (resolved.location.page === 'landing') {
    return (
      <LandingPage
        signedIn={Boolean(user)}
        onNavigate={(nextPath) => navigatePath(nextPath)}
      />
    );
  }

  if (resolved.location.page === 'auth' || !user) {
    const mode = resolved.location.page === 'auth' ? resolved.location.mode : 'login';
    return (
      <AuthScreen
        initialMode={mode}
        onModeChange={(nextMode) =>
          navigatePath(nextMode === 'signup' ? '/register' : '/login', { replace: true })
        }
        onBackHome={() => navigatePath('/')}
        onAuthenticated={(session) => {
          setUser(session);
          navigatePath('/workspace');
        }}
      />
    );
  }

  const route = resolved.location;
  const currentSection = navigation.find((item) => item.id === route.section)!;
  const accountName = user.name || user.email.split('@')[0];
  const initials = accountName.split(/[\s._-]+/).slice(0, 2).map((part) => part.charAt(0)).join('').toUpperCase();
  const searchable = [...owned, ...shared];
  const query = search.trim().toLowerCase();
  const matches = searchable.filter((doc) =>
    [doc.filename, doc.ownerName, doc.ownerEmail].some((value) => value?.toLowerCase().includes(query)),
  );
  const openDocument = (id: string) => navigateWorkspace('documents', id);
  const chooseFile = () => uploadInput.current?.click();

  const knownEvidenceFilename = route.evidenceId
    ? (evidenceContext?.id === route.evidenceId ? evidenceContext.filename : undefined) ??
      searchable.find((doc) => doc.id === route.evidenceId)?.filename
    : undefined;

  return (
    <div className="vault-layout">
      {mobileNavOpen && <button className="vault-scrim" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />}
      <aside className={`vault-sidebar ${mobileNavOpen ? 'is-open' : ''}`}>
        <button type="button" className="vault-brand" onClick={() => navigateWorkspace('overview')}>
          <span className="vault-brand-mark"><LockKeyhole size={19} /></span>
          <span>TrustVault<small>Secure workspace</small></span>
        </button>
        <nav className="vault-navigation" aria-label="Workspace navigation">
          <p>Workspace</p>
          {navigation.map(({ id, label, icon: Icon }) => (
            <button type="button" key={id} aria-current={route.section === id ? 'page' : undefined}
              onClick={() => navigateWorkspace(id)}>
              <Icon size={18} aria-hidden="true" /><span>{label}</span>
              {route.section === id && <ChevronRight className="vault-nav-arrow" size={15} aria-hidden="true" />}
            </button>
          ))}
        </nav>
        <div className="vault-profile">
          <span className="vault-avatar" aria-hidden="true">{initials}</span>
          <div><strong>{accountName}</strong><small>{user.role === 'ADMIN' ? 'Administrator' : 'Member'}</small></div>
          <button type="button" className="vault-signout" aria-label="Sign out" title="Sign out" onClick={() => void handleSignOut()}><LogOut size={16} /></button>
        </div>
      </aside>

      <div className="vault-main">
        <header className="vault-topbar">
          <div className="vault-breadcrumb">
            <button type="button" className="vault-icon-button vault-menu-toggle" aria-label="Open navigation" aria-expanded={mobileNavOpen} onClick={() => setMobileNavOpen(true)}><Menu size={20} /></button>
            <span className="vault-crumb-root">Workspace</span><ChevronRight className="vault-crumb-root" size={14} aria-hidden="true" />
            <span>{currentSection.label}</span>
            {route.docId && <><ChevronRight size={14} aria-hidden="true" /><span>Details</span></>}
            {route.evidenceId && <><ChevronRight size={14} aria-hidden="true" /><span>Document evidence</span></>}
          </div>
          <div className="vault-topbar-actions">
            <button className="vault-search-trigger" type="button" aria-label="Find documents" onClick={openSearch}>
              <Search size={17} /><span>Find documents</span><kbd>⌘ / Ctrl K</kbd>
            </button>
            <CornerButton
              label={uploading ? 'Uploading…' : 'Upload'}
              tone="pine"
              size="xs"
              disabled={uploading}
              onClick={chooseFile}
              icon={<Upload size={15} aria-hidden="true" />}
            />
            <input ref={uploadInput} type="file" hidden onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void handleUpload(file);
            }} />
          </div>
        </header>
        <main className="vault-content">
          {notification && (
            <div role={notification.error ? 'alert' : 'status'} className={`vault-notice ${notification.error ? 'error' : ''}`}>
              <span>{notification.message}</span>
              <button className="vault-icon-button" type="button" aria-label="Dismiss message" onClick={() => setNotification(null)}><X size={16} /></button>
            </div>
          )}
          {docsError && !route.docId && route.section !== 'audit' && (
            <div role="alert" className="vault-notice error">
              <span>{docsError}</span>
              <CornerButton label="Retry" tone="secondary" size="xs" onClick={() => void loadDocuments()} />
            </div>
          )}
          {route.docId ? (
            <DocumentDetailView key={route.docId} docId={route.docId} currentUser={user}
              onBack={() => navigateWorkspace('documents')} onOpenEvidence={openEvidence}
              onDocumentDeleted={async () => { navigateWorkspace('documents'); await loadDocuments(); }} />
          ) : route.section === 'overview' ? (
            <WorkspaceOverview owned={owned} shared={shared} loading={loading}
              onUpload={chooseFile} uploading={uploading} onOpen={openDocument}
              onDocuments={() => navigateWorkspace('documents')} onAccess={() => navigateWorkspace('access')} />
          ) : route.section === 'documents' ? (
            <DashboardView owned={owned} shared={shared} loading={loading} onSelectDocument={openDocument} onUpload={chooseFile} />
          ) : route.section === 'access' ? (
            <AccessReview shared={shared} loadingDocuments={loading} onOpenDocument={openDocument} onOpenEvidence={openEvidence} />
          ) : (
            <AuditTrailView
              key={route.evidenceId ?? 'all'}
              evidence={route.evidenceId ? { id: route.evidenceId, filename: knownEvidenceFilename } : undefined}
              onBack={
                route.evidenceId
                  ? () => {
                      const historyFrom = (window.history.state as { fromPath?: unknown } | null)
                        ?.fromPath;
                      const safeHistoryFrom =
                        typeof historyFrom === 'string' && isWorkspacePathname(historyFrom)
                          ? historyFrom
                          : undefined;
                      const backTo =
                        safeHistoryFrom ??
                        (evidenceContext?.id === route.evidenceId
                          ? (evidenceContext?.fromPath ?? '/workspace/audit')
                          : '/workspace/audit');
                      navigatePath(backTo);
                    }
                  : undefined
              }
            />
          )}
        </main>
      </div>

      <dialog ref={searchDialog} className="vault-search-dialog" aria-labelledby="vault-find-title"
        onClick={(event) => { if (event.target === event.currentTarget) searchDialog.current?.close(); }}>
        <div className="vault-dialog-body">
          <div className="vault-panel-heading">
            <h2 id="vault-find-title">Find documents</h2>
            <button type="button" className="vault-icon-button" aria-label="Close search" onClick={() => searchDialog.current?.close()}><X size={18} /></button>
          </div>
          <label className="vault-search-field"><Search size={17} aria-hidden="true" />
            <input ref={searchInput} aria-label="Search filenames or owners" type="search" placeholder="Search filenames or owners" value={search} onChange={(event) => setSearch(event.target.value)} />
          </label>
          <p className="vault-search-count" aria-live="polite">{loading ? 'Loading documents…' : `${matches.length} matching document${matches.length === 1 ? '' : 's'}`}</p>
          <div className="vault-dialog-results">
            {matches.map((doc) => (
              <button type="button" key={doc.id} onClick={() => { searchDialog.current?.close(); navigateWorkspace('documents', doc.id); }}>
                <FolderClosed size={18} aria-hidden="true" />
                <span>{doc.filename}<small>{doc.access === 'OWNER' ? 'My documents' : 'Shared with me'}</small></span>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>
      </dialog>
    </div>
  );
}
