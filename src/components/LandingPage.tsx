import { useState } from 'react';
import {
  ArrowDownToLine,
  ArrowRight,
  Clock3,
  Eye,
  FileClock,
  FolderLock,
  LockKeyhole,
  RotateCcw,
  ShieldCheck,
  ShieldHalf,
  Upload,
  UserMinus,
  UsersRound,
} from 'lucide-react';
import { type SessionUser } from '../lib/api.ts';
import { vaultArtworkUrl } from '../lib/vaultArtwork.ts';

interface LandingPageProps {
  user: SessionUser | null;
  onNavigate: (path: string) => void;
}

interface SampleGrant {
  id: string;
  filename: string;
  recipientName: string;
  recipientEmail: string;
  permission: 'VIEW' | 'DOWNLOAD';
  ageDays: number;
  updatedLabel: string;
  enforcementNote: string;
  events: Array<{
    seq: number;
    action: 'Uploaded' | 'Shared' | 'Viewed' | 'Downloaded';
    actor: string;
    when: string;
    hashPrefix: string;
  }>;
}

const SAMPLE_GRANTS: SampleGrant[] = [
  {
    id: 'sample-nda',
    filename: 'Q4-Vendor-Briefing.txt',
    recipientName: 'Maya Lin',
    recipientEmail: 'maya.lin@example.com',
    permission: 'VIEW',
    ageDays: 34,
    updatedLabel: '34 days ago',
    enforcementNote:
      'Server returns a 32 KB UTF-8 text preview with no-store caching; original file download returns 403.',
    events: [
      {
        seq: 14,
        action: 'Viewed',
        actor: 'maya.lin@example.com',
        when: 'Today, 09:42 UTC',
        hashPrefix: '8b2e91f4c0a3...d917',
      },
      {
        seq: 11,
        action: 'Shared',
        actor: 'owner@example.com',
        when: '34 days ago',
        hashPrefix: '3d941ab87e12...40b2',
      },
      {
        seq: 9,
        action: 'Uploaded',
        actor: 'owner@example.com',
        when: '34 days ago',
        hashPrefix: '1f70a6c289de...918c',
      },
    ],
  },
  {
    id: 'sample-audit-pdf',
    filename: 'Supplier-Security-Review.pdf',
    recipientName: 'Devon Patel',
    recipientEmail: 'devon.patel@example.com',
    permission: 'DOWNLOAD',
    ageDays: 4,
    updatedLabel: '4 days ago',
    enforcementNote:
      'Download allowed while active; non-owners cannot manage shares or delete the file.',
    events: [
      {
        seq: 18,
        action: 'Downloaded',
        actor: 'devon.patel@example.com',
        when: 'Yesterday, 16:15 UTC',
        hashPrefix: 'c4e28019ba47...62f0',
      },
      {
        seq: 16,
        action: 'Shared',
        actor: 'owner@example.com',
        when: '4 days ago',
        hashPrefix: '9a55dc310f82...14e9',
      },
      {
        seq: 15,
        action: 'Uploaded',
        actor: 'owner@example.com',
        when: '4 days ago',
        hashPrefix: '70b14e98c311...55a1',
      },
    ],
  },
];

const HOW_IT_WORKS_STEPS = [
  {
    step: '01',
    title: 'Upload',
    icon: Upload,
    description:
      'Store confidential files (up to 10 MB) in PostgreSQL. New uploads stay private to the owner by default and return 404 to everyone else.',
  },
  {
    step: '02',
    title: 'Share',
    icon: UsersRound,
    description:
      'Grant specific users View only (32 KB server-generated text preview, original withheld) or Download permission.',
  },
  {
    step: '03',
    title: 'Revoke',
    icon: UserMinus,
    description:
      'Remove any active recipient share at once from Access Review or Document Details. Previously working URLs stop returning data immediately.',
  },
  {
    step: '04',
    title: 'Review',
    icon: FileClock,
    description:
      'Filter stale or download-enabled grants, inspect hash-chained document evidence over the past 7 UTC days, and export filtered CSV reports.',
  },
] as const;

export function LandingPage({ user, onNavigate }: LandingPageProps) {
  const [selectedId, setSelectedId] = useState<string>(SAMPLE_GRANTS[0].id);
  const [revokedIds, setRevokedIds] = useState<string[]>([]);
  const [showEvidence, setShowEvidence] = useState(false);

  const selected =
    SAMPLE_GRANTS.find((grant) => grant.id === selectedId) ?? SAMPLE_GRANTS[0];
  const isRevoked = revokedIds.includes(selected.id);

  function handleToggleRevoke(id: string) {
    setRevokedIds((current) =>
      current.includes(id) ? current : [...current, id],
    );
  }

  function handleResetPreview() {
    setRevokedIds([]);
    setShowEvidence(false);
    setSelectedId(SAMPLE_GRANTS[0].id);
  }

  return (
    <div className="vault-landing">
      <header className="vault-landing-header">
        <div className="vault-landing-header-inner">
          <a
            href="/"
            className="vault-landing-brand"
            onClick={(event) => {
              event.preventDefault();
              onNavigate('/');
            }}
          >
            <span className="vault-brand-mark">
              <LockKeyhole size={19} aria-hidden="true" />
            </span>
            <span>TrustVault</span>
          </a>

          <nav className="vault-landing-nav" aria-label="Landing sections">
            <a href="#access-preview">Access preview</a>
            <a href="#how-it-works">How it works</a>
          </nav>

          <div className="vault-landing-actions">
            {user ? (
              <button
                type="button"
                className="vault-button primary"
                onClick={() => onNavigate('/workspace')}
              >
                <span>Open workspace</span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="vault-button secondary"
                  onClick={() => onNavigate('/signin')}
                >
                  Sign in
                </button>
                <button
                  type="button"
                  className="vault-button primary"
                  onClick={() => onNavigate('/signup')}
                >
                  Create account
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="vault-landing-main">
        <section className="vault-landing-hero" aria-labelledby="landing-hero-title">
          <img src={vaultArtworkUrl} alt="" fetchPriority="high" />
          <div className="vault-landing-hero-body">
            <div className="vault-landing-eyebrow">
              <ShieldCheck size={15} aria-hidden="true" />
              <span>Private by default · Hash-chained evidence</span>
            </div>
            <h1 id="landing-hero-title">
              Control who can view or download a document, revoke access, and
              review the evidence for that file.
            </h1>
            <p className="vault-landing-lead">
              Keep sensitive files locked in PostgreSQL, share View-only
              previews without exposing source downloads, and audit every
              action in a tamper-evident SHA-256 log.
            </p>
            <div className="vault-action-group">
              {user ? (
                <button
                  type="button"
                  className="vault-button hero"
                  onClick={() => onNavigate('/workspace')}
                >
                  <span>Open workspace</span>
                  <ArrowRight size={17} aria-hidden="true" />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="vault-button hero"
                    onClick={() => onNavigate('/signup')}
                  >
                    <span>Create account</span>
                    <ArrowRight size={17} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="vault-button hero-outline"
                    onClick={() => onNavigate('/signin')}
                  >
                    Sign in
                  </button>
                </>
              )}
            </div>
          </div>
        </section>

        <section
          id="access-preview"
          className="vault-landing-section"
          aria-labelledby="access-preview-heading"
        >
          <div className="vault-landing-section-head">
            <div>
              <span className="vault-pill violet">
                <ShieldHalf size={13} aria-hidden="true" />
                Interactive preview · Synthetic sample data
              </span>
              <h2 id="access-preview-heading">
                Inspect grants, test revocation, and review file evidence
              </h2>
              <p>
                This preview runs strictly on sample data in your browser. No
                private files or backend records are loaded on the public page.
              </p>
            </div>
            {(revokedIds.length > 0 || showEvidence) && (
              <button
                type="button"
                className="vault-button secondary"
                onClick={handleResetPreview}
              >
                <RotateCcw size={15} aria-hidden="true" />
                <span>Reset sample</span>
              </button>
            )}
          </div>

          <div className="vault-preview-shell">
            <div className="vault-preview-grants" aria-label="Sample active grants">
              {SAMPLE_GRANTS.map((grant) => {
                const revoked = revokedIds.includes(grant.id);
                const active = grant.id === selected.id;
                return (
                  <button
                    key={grant.id}
                    type="button"
                    aria-pressed={active}
                    className={`vault-preview-grant-row ${active ? 'is-selected' : ''}`}
                    onClick={() => {
                      setSelectedId(grant.id);
                    }}
                  >
                    <span className="vault-file-mark violet">
                      <FolderLock size={18} aria-hidden="true" />
                    </span>
                    <span className="vault-preview-grant-meta">
                      <strong>{grant.filename}</strong>
                      <small>
                        {grant.recipientName} · {grant.recipientEmail}
                      </small>
                    </span>
                    <span
                      className={`vault-pill ${
                        revoked
                          ? 'rose'
                          : grant.permission === 'VIEW'
                            ? 'violet'
                            : 'green'
                      }`}
                    >
                      {revoked ? (
                        <>
                          <UserMinus size={12} aria-hidden="true" />
                          Revoked (sample)
                        </>
                      ) : grant.permission === 'VIEW' ? (
                        <>
                          <Eye size={12} aria-hidden="true" />
                          View only
                        </>
                      ) : (
                        <>
                          <ArrowDownToLine size={12} aria-hidden="true" />
                          Download
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="vault-preview-inspector" aria-live="polite">
              <div className="vault-preview-inspector-head">
                <div>
                  <span className="vault-preview-kicker">
                    Sample grant inspection
                  </span>
                  <h3>{selected.filename}</h3>
                  <p>
                    Recipient: {selected.recipientName} ({selected.recipientEmail})
                  </p>
                </div>
                <span className={`vault-pill ${selected.ageDays >= 30 ? 'rose' : 'neutral'}`}>
                  <Clock3 size={12} aria-hidden="true" />
                  {selected.updatedLabel}
                </span>
              </div>

              <div className="vault-preview-status">
                {isRevoked ? (
                  <p role="status" className="vault-preview-revoked-note">
                    <strong>Sample grant revoked:</strong> In the real app,
                    metadata, preview, and download URLs for{' '}
                    <code>{selected.recipientEmail}</code> immediately return{' '}
                    <code>404</code>.
                  </p>
                ) : (
                  <p className="vault-preview-rule-note">
                    <strong>Enforced rule:</strong> {selected.enforcementNote}
                  </p>
                )}
              </div>

              <div className="vault-action-group">
                <button
                  type="button"
                  className="vault-button secondary"
                  aria-expanded={showEvidence}
                  onClick={() => setShowEvidence((current) => !current)}
                >
                  <FileClock size={16} aria-hidden="true" />
                  <span>{showEvidence ? 'Hide audit history' : 'Open audit history'}</span>
                </button>
                <button
                  type="button"
                  className="vault-button danger"
                  disabled={isRevoked}
                  onClick={() => handleToggleRevoke(selected.id)}
                >
                  <UserMinus size={16} aria-hidden="true" />
                  <span>{isRevoked ? 'Revoked in preview' : 'Revoke preview'}</span>
                </button>
              </div>

              {showEvidence && (
                <div className="vault-preview-evidence">
                  <div className="vault-preview-evidence-head">
                    <strong>Sample document evidence</strong>
                    <span>Synthetic chain preview</span>
                  </div>
                  <ul>
                    {isRevoked && (
                      <li>
                        <span className="vault-pill rose">Access revoked</span>
                        <span>owner@example.com · Just now (preview)</span>
                        <code>e71c49a0b3f8...90a4</code>
                      </li>
                    )}
                    {selected.events.map((event) => (
                      <li key={event.seq}>
                        <span className="vault-pill violet">{event.action}</span>
                        <span>
                          {event.actor} · {event.when}
                        </span>
                        <code>{event.hashPrefix}</code>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </section>

        <section
          id="how-it-works"
          className="vault-landing-section"
          aria-labelledby="how-it-works-heading"
        >
          <div className="vault-landing-section-head">
            <div>
              <span className="vault-pill neutral">
                <LockKeyhole size={13} aria-hidden="true" />
                How it works
              </span>
              <h2 id="how-it-works-heading">
                Server-verified control from upload through review
              </h2>
            </div>
          </div>

          <div className="vault-how-grid">
            {HOW_IT_WORKS_STEPS.map(({ step, title, icon: Icon, description }) => (
              <article key={step} className="vault-how-card">
                <div className="vault-how-card-top">
                  <span className="vault-file-mark violet">
                    <Icon size={19} aria-hidden="true" />
                  </span>
                  <span className="vault-how-step">{step}</span>
                </div>
                <h3>{title}</h3>
                <p>{description}</p>
              </article>
            ))}
          </div>
        </section>
      </main>

      <footer className="vault-landing-footer">
        <div className="vault-landing-footer-inner">
          <div className="vault-landing-footer-brand">
            <LockKeyhole size={16} aria-hidden="true" />
            <span>TrustVault · Server-enforced document sharing</span>
          </div>
          <div className="vault-action-group">
            {user ? (
              <button
                type="button"
                className="vault-text-button"
                onClick={() => onNavigate('/workspace')}
              >
                Open workspace
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="vault-text-button"
                  onClick={() => onNavigate('/signin')}
                >
                  Sign in
                </button>
                <button
                  type="button"
                  className="vault-text-button"
                  onClick={() => onNavigate('/signup')}
                >
                  Create account
                </button>
              </>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
