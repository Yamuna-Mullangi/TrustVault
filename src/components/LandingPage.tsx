import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Check,
  Eye,
  FileCheck2,
  FileLock2,
  FileText,
  Fingerprint,
  LockKeyhole,
  Pause,
  Play,
  ShieldCheck,
  UserRoundMinus,
  UsersRound,
} from 'lucide-react';
import { vaultArtworkUrl } from '../lib/vaultArtwork.ts';

export type SitePath = '/' | '/login' | '/register' | '/workspace';

interface LandingPageProps {
  signedIn: boolean;
  onNavigate: (path: SitePath) => void;
}

const features = [
  {
    title: 'Set precise permissions',
    description:
      'Let someone preview a supported file or grant permission to download the original.',
    icon: Eye,
    color: 'moss',
  },
  {
    title: 'Review and revoke access',
    description:
      'See who can still open each file. Remove a grant as soon as it’s no longer needed.',
    icon: UsersRound,
    color: 'clay',
  },
  {
    title: 'Trace the activity',
    description:
      'Find the actor, document, and timestamp behind a share, view, download, or revocation.',
    icon: Fingerprint,
    color: 'wheat',
  },
] as const;

const example = [
  {
    name: 'Grant access',
    icon: ShieldCheck,
    title: 'Choose what your recipient can do',
    description:
      'Maya can preview the note. The original download requires a separate permission.',
    status: 'View only',
    event: 'Access granted',
  },
  {
    name: 'Review permissions',
    icon: UsersRound,
    title: 'Know who still has access',
    description:
      'Find active permissions by recipient, document, or download access.',
    status: 'Active grant',
    event: 'Grant available for review',
  },
  {
    name: 'Revoke access',
    icon: UserRoundMinus,
    title: 'Stop future requests',
    description:
      'Maya’s next request for the note is refused and the revocation is recorded.',
    status: 'Revoked',
    event: 'Access revoked',
  },
] as const;

function follow(
  event: MouseEvent<HTMLAnchorElement>,
  path: SitePath,
  navigate: LandingPageProps['onNavigate'],
) {
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  event.preventDefault();
  navigate(path);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readMedia(query: string, fallback: boolean): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return fallback;
  }
  return window.matchMedia(query).matches;
}

function subscribeMedia(
  query: string,
  fallback: boolean,
  onChange: (matches: boolean) => void,
): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    onChange(fallback);
    return () => {};
  }
  const mql = window.matchMedia(query);
  onChange(mql.matches);
  const handler = (event: MediaQueryListEvent) => onChange(event.matches);
  mql.addEventListener('change', handler);
  return () => mql.removeEventListener('change', handler);
}

export function LandingPage({ signedIn, onNavigate }: LandingPageProps) {
  const [paused, setPaused] = useState(false);
  const [step, setStep] = useState(0);
  const [fineHover, setFineHover] = useState(() =>
    readMedia('(hover: hover) and (pointer: fine)', false),
  );
  const [reducedMotion, setReducedMotion] = useState(() =>
    readMedia('(prefers-reduced-motion: reduce)', false),
  );

  const heroRef = useRef<HTMLElement>(null);
  const heroRaf = useRef<number | null>(null);
  const heroTarget = useRef({ x: 0, y: 0, spotX: 72, spotY: 48, glow: 0 });
  const heroCurrent = useRef({ x: 0, y: 0, spotX: 72, spotY: 48, glow: 0 });

  const cardRefs = useRef<Array<HTMLElement | null>>([]);
  const cardRafs = useRef<Record<number, number | undefined>>({});
  const cardTargets = useRef<Record<number, { x: number; y: number; glow: number }>>({});

  useEffect(() => {
    const unsubFine = subscribeMedia(
      '(hover: hover) and (pointer: fine)',
      false,
      setFineHover,
    );
    const unsubReduce = subscribeMedia(
      '(prefers-reduced-motion: reduce)',
      false,
      setReducedMotion,
    );
    return () => {
      unsubFine();
      unsubReduce();
    };
  }, []);

  const interactiveMotion = fineHover && !reducedMotion && !paused;

  useEffect(() => {
    const heroEl = heroRef.current;

    if (!interactiveMotion) {
      if (heroRaf.current !== null) {
        cancelAnimationFrame(heroRaf.current);
        heroRaf.current = null;
      }
      heroTarget.current = { x: 0, y: 0, spotX: 72, spotY: 48, glow: 0 };
      heroCurrent.current = { x: 0, y: 0, spotX: 72, spotY: 48, glow: 0 };
      if (heroEl) {
        heroEl.style.setProperty('--hero-px', '0px');
        heroEl.style.setProperty('--hero-py', '0px');
        heroEl.style.setProperty('--hero-lx', '0px');
        heroEl.style.setProperty('--hero-ly', '0px');
        heroEl.style.setProperty('--spot-opacity', '0');
      }

      for (const [idxStr, rafId] of Object.entries(cardRafs.current)) {
        if (rafId !== undefined) cancelAnimationFrame(rafId);
        const card = cardRefs.current[Number(idxStr)];
        if (card) card.style.setProperty('--card-glow', '0');
      }
      cardRafs.current = {};
      return;
    }

    return () => {
      if (heroRaf.current !== null) {
        cancelAnimationFrame(heroRaf.current);
        heroRaf.current = null;
      }
      for (const rafId of Object.values(cardRafs.current)) {
        if (rafId !== undefined) cancelAnimationFrame(rafId);
      }
      cardRafs.current = {};
    };
  }, [interactiveMotion]);

  function scheduleHeroFrame() {
    if (heroRaf.current !== null) return;

    const tick = () => {
      heroRaf.current = null;
      const el = heroRef.current;
      if (!el) return;

      const cur = heroCurrent.current;
      const tgt = heroTarget.current;
      const ease = 0.16;

      cur.x += (tgt.x - cur.x) * ease;
      cur.y += (tgt.y - cur.y) * ease;
      cur.spotX += (tgt.spotX - cur.spotX) * 0.22;
      cur.spotY += (tgt.spotY - cur.spotY) * 0.22;
      cur.glow += (tgt.glow - cur.glow) * 0.18;

      const done =
        Math.abs(tgt.x - cur.x) < 0.002 &&
        Math.abs(tgt.y - cur.y) < 0.002 &&
        Math.abs(tgt.spotX - cur.spotX) < 0.05 &&
        Math.abs(tgt.spotY - cur.spotY) < 0.05 &&
        Math.abs(tgt.glow - cur.glow) < 0.004;

      if (done) {
        cur.x = tgt.x;
        cur.y = tgt.y;
        cur.spotX = tgt.spotX;
        cur.spotY = tgt.spotY;
        cur.glow = tgt.glow;
      }

      el.style.setProperty('--hero-px', `${(cur.x * 10).toFixed(2)}px`);
      el.style.setProperty('--hero-py', `${(cur.y * 10).toFixed(2)}px`);
      el.style.setProperty('--hero-lx', `${(cur.x * 16).toFixed(2)}px`);
      el.style.setProperty('--hero-ly', `${(cur.y * 16).toFixed(2)}px`);
      el.style.setProperty('--spot-x', `${cur.spotX.toFixed(2)}%`);
      el.style.setProperty('--spot-y', `${cur.spotY.toFixed(2)}%`);
      el.style.setProperty('--spot-opacity', cur.glow.toFixed(3));

      if (!done) {
        heroRaf.current = requestAnimationFrame(tick);
      }
    };

    heroRaf.current = requestAnimationFrame(tick);
  }

  function handleHeroPointerMove(event: PointerEvent<HTMLElement>) {
    if (!interactiveMotion || event.pointerType === 'touch') return;
    const el = heroRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const relX = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const relY = clamp((event.clientY - rect.top) / rect.height, 0, 1);

    heroTarget.current = {
      x: (relX - 0.5) * 2,
      y: (relY - 0.5) * 2,
      spotX: clamp(relX * 100, 32, 96),
      spotY: clamp(relY * 100, 10, 90),
      glow: 1,
    };
    scheduleHeroFrame();
  }

  function handleHeroPointerLeave() {
    if (!interactiveMotion) return;
    heroTarget.current = {
      ...heroTarget.current,
      x: 0,
      y: 0,
      glow: 0,
    };
    scheduleHeroFrame();
  }

  function scheduleCardFrame(index: number) {
    if (cardRafs.current[index] !== undefined) return;
    cardRafs.current[index] = requestAnimationFrame(() => {
      delete cardRafs.current[index];
      const card = cardRefs.current[index];
      const target = cardTargets.current[index];
      if (!card || !target) return;
      card.style.setProperty('--card-x', `${target.x.toFixed(1)}%`);
      card.style.setProperty('--card-y', `${target.y.toFixed(1)}%`);
      card.style.setProperty('--card-glow', String(target.glow));
    });
  }

  function handleCardPointerMove(
    index: number,
    event: PointerEvent<HTMLElement>,
  ) {
    if (!interactiveMotion || event.pointerType === 'touch') return;
    const card = cardRefs.current[index];
    if (!card) return;
    const rect = card.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    cardTargets.current[index] = {
      x: clamp(((event.clientX - rect.left) / rect.width) * 100, 0, 100),
      y: clamp(((event.clientY - rect.top) / rect.height) * 100, 0, 100),
      glow: 1,
    };
    scheduleCardFrame(index);
  }

  function handleCardPointerLeave(index: number) {
    if (!interactiveMotion) return;
    const prev = cardTargets.current[index] ?? { x: 85, y: 15, glow: 0 };
    cardTargets.current[index] = { ...prev, glow: 0 };
    scheduleCardFrame(index);
  }

  const current = example[step];
  const destination: SitePath = signedIn ? '/workspace' : '/register';
  const actionText = signedIn ? 'Open workspace' : 'Create an account';

  return (
    <div
      className="motion-site"
      id="top"
      data-motion-paused={paused}
      data-interactive-motion={interactiveMotion}
    >
      <a className="motion-skip" href="#landing-main">
        Skip to content
      </a>
      <header className="motion-header">
        <div className="motion-frame motion-navbar">
          <a href="/" className="motion-brand" aria-label="TrustVault home">
            <span>
              <LockKeyhole size={18} strokeWidth={2.15} aria-hidden="true" />
            </span>
            TrustVault
          </a>
          <nav className="motion-links" aria-label="Site navigation">
            <a href="#features">Features</a>
            <a href="#workflow">How it works</a>
          </nav>
          <div className="motion-nav-actions">
            {!signedIn && (
              <a
                className="motion-login"
                href="/login"
                onClick={(event) => follow(event, '/login', onNavigate)}
              >
                Sign in
              </a>
            )}
            <a
              className="motion-button pine"
              href={destination}
              onClick={(event) => follow(event, destination, onNavigate)}
            >
              {signedIn ? 'Open workspace' : 'Get started'}{' '}
              <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </div>
        </div>
      </header>
      <main id="landing-main">
        <section
          ref={heroRef}
          className="motion-hero"
          aria-labelledby="landing-heading"
          data-paused={paused}
          onPointerMove={handleHeroPointerMove}
          onPointerLeave={handleHeroPointerLeave}
        >
          <div className="motion-art" aria-hidden="true">
            <div className="motion-art-depth">
              <img src={vaultArtworkUrl} alt="" fetchPriority="high" />
            </div>
            <div className="motion-spotlight" />
            <div className="motion-halo" />
            <div className="motion-beam" />
          </div>
          <div className="motion-frame motion-hero-inner">
            <div className="motion-hero-copy">
              <p className="motion-kicker">
                <LockKeyhole size={14} aria-hidden="true" /> Private document sharing
              </p>
              <h1 id="landing-heading">
                Share the file.
                <br />
                <em>Keep control.</em>
              </h1>
              <p className="motion-intro">
                Give people the access they need. Revoke it when plans change. See what
                happened in the audit trail.
              </p>
              <div className="motion-hero-actions">
                <a
                  className="motion-button brass"
                  href={destination}
                  onClick={(event) => follow(event, destination, onNavigate)}
                >
                  {actionText} <ArrowRight size={18} aria-hidden="true" />
                </a>
                <a className="motion-button outline" href="#workflow">
                  See how it works <ArrowDown size={16} aria-hidden="true" />
                </a>
              </div>
            </div>
            <span className="motion-hero-label">
              <ShieldCheck size={17} aria-hidden="true" /> Private by default
            </span>
            <button
              type="button"
              className="motion-toggle"
              aria-pressed={paused}
              aria-label={
                paused ? 'Play background motion' : 'Pause background motion'
              }
              title={paused ? 'Play motion' : 'Pause motion'}
              onClick={() => setPaused((value) => !value)}
            >
              {paused ? (
                <Play size={16} aria-hidden="true" />
              ) : (
                <Pause size={16} aria-hidden="true" />
              )}
            </button>
          </div>
        </section>

        <section
          className="motion-frame motion-features"
          id="features"
          aria-labelledby="features-heading"
        >
          <div className="motion-section-head">
            <h2 id="features-heading">Stay in control after you share.</h2>
            <p>Set permissions up front and revisit them when they change.</p>
          </div>
          <div className="motion-feature-grid">
            {features.map(({ title, description, icon: Icon, color }, index) => (
              <article
                className="motion-feature"
                key={title}
                ref={(el) => {
                  cardRefs.current[index] = el;
                }}
                onPointerMove={(event) => handleCardPointerMove(index, event)}
                onPointerLeave={() => handleCardPointerLeave(index)}
              >
                <span className={`motion-feature-icon ${color}`}>
                  <Icon size={23} strokeWidth={1.75} aria-hidden="true" />
                </span>
                <h3>{title}</h3>
                <p>{description}</p>
              </article>
            ))}
          </div>
        </section>

        <section
          className="motion-frame motion-workflow"
          id="workflow"
          aria-labelledby="workflow-heading"
        >
          <div className="motion-workflow-copy">
            <p className="motion-section-tag">
              <FileLock2 size={16} aria-hidden="true" /> How it works
            </p>
            <h2 id="workflow-heading">One file. Every access decision.</h2>
            <p>
              Try the steps to see how a document moves from a grant to review and
              revocation.
            </p>
            <div
              className="motion-workflow-steps"
              role="group"
              aria-label="Example workflow steps"
            >
              {example.map(({ name, icon: Icon }, index) => (
                <button
                  type="button"
                  key={name}
                  aria-pressed={step === index}
                  onClick={() => setStep(index)}
                >
                  <Icon size={18} aria-hidden="true" /> {name}{' '}
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
          <div className="motion-example" aria-live="polite">
            <div className="motion-example-head">
              <span>
                <FileCheck2 size={19} aria-hidden="true" /> Document access
              </span>
              <span>Example</span>
            </div>
            <div className="motion-example-body" key={step}>
              <div className="motion-example-file">
                <span className="motion-feature-icon wheat">
                  <FileText size={21} aria-hidden="true" />
                </span>
                <span>
                  <strong>Supplier handover.txt</strong>
                  <small>Maya Patel</small>
                </span>
                <span
                  className={`motion-example-status ${step === 2 ? 'revoked' : ''}`}
                >
                  {current.status}
                </span>
              </div>
              <h3>{current.title}</h3>
              <p>{current.description}</p>
              <div className="motion-example-event">
                <Check size={16} aria-hidden="true" /> {current.event}
              </div>
            </div>
          </div>
        </section>
      </main>
      <footer className="motion-footer">
        <div className="motion-frame">
          <a href="#top" className="motion-brand">
            <span>
              <LockKeyhole size={18} aria-hidden="true" />
            </span>
            TrustVault
          </a>
          <a
            className="motion-footer-action"
            href={destination}
            onClick={(event) => follow(event, destination, onNavigate)}
          >
            {actionText} <ArrowUpRight size={16} aria-hidden="true" />
          </a>
        </div>
      </footer>
    </div>
  );
}
