/*
 * From Uiverse.io by Vosoone - https://uiverse.io/Vosoone/smooth-penguin-53
 * MIT License, Copyright (c) Vosoone (Vosoone)
 */

import { useId } from 'react';
import './CircuitLoader.css';

interface CircuitLoaderProps {
  label?: string;
  compact?: boolean;
  chipText?: string;
}

export function CircuitLoader({
  label = 'Loading…',
  compact = false,
  chipText = 'Loading',
}: CircuitLoaderProps) {
  const uid = useId().replace(/:/g, '');
  const chipGradId = `tv-chip-${uid}`;
  const textGradId = `tv-text-${uid}`;
  const pinGradId = `tv-pin-${uid}`;
  const tracesId = `tv-traces-${uid}`;

  return (
    <div
      className={`tv-circuit-loader${compact ? ' is-compact' : ''}`}
      role="status"
      aria-live="polite"
    >
      <div className="tv-circuit-loader-board" aria-hidden="true">
        <svg viewBox="0 0 800 420" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id={chipGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#275847" />
              <stop offset="100%" stopColor="#142a21" />
            </linearGradient>

            <linearGradient id={textGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#f8f6ed" />
              <stop offset="100%" stopColor="#ebd1a1" />
            </linearGradient>

            <linearGradient id={pinGradId} x1="1" y1="0" x2="0" y2="0">
              <stop offset="0%" stopColor="#ebd1a1" />
              <stop offset="50%" stopColor="#a9b89e" />
              <stop offset="100%" stopColor="#4f6457" />
            </linearGradient>
          </defs>

          <g id={tracesId}>
            <path d="M100 100 H200 V210 H326" className="tv-trace-bg" />
            <path d="M100 100 H200 V210 H326" className="tv-trace-flow tv-trace-copper" />

            <path d="M80 180 H180 V230 H326" className="tv-trace-bg" />
            <path d="M80 180 H180 V230 H326" className="tv-trace-flow tv-trace-sage" />

            <path d="M60 260 H150 V250 H326" className="tv-trace-bg" />
            <path d="M60 260 H150 V250 H326" className="tv-trace-flow tv-trace-brass" />

            <path d="M100 350 H200 V270 H326" className="tv-trace-bg" />
            <path d="M100 350 H200 V270 H326" className="tv-trace-flow tv-trace-sage" />

            <path d="M700 90 H560 V210 H474" className="tv-trace-bg" />
            <path d="M700 90 H560 V210 H474" className="tv-trace-flow tv-trace-sage" />

            <path d="M740 160 H580 V230 H474" className="tv-trace-bg" />
            <path d="M740 160 H580 V230 H474" className="tv-trace-flow tv-trace-brass" />

            <path d="M720 250 H590 V250 H474" className="tv-trace-bg" />
            <path d="M720 250 H590 V250 H474" className="tv-trace-flow tv-trace-copper" />

            <path d="M680 340 H570 V270 H474" className="tv-trace-bg" />
            <path d="M680 340 H570 V270 H474" className="tv-trace-flow tv-trace-brass" />
          </g>

          <rect
            x="330"
            y="190"
            width="140"
            height="100"
            rx="20"
            ry="20"
            fill={`url(#${chipGradId})`}
            stroke="#1f4435"
            strokeWidth="3"
          />

          <g>
            <rect x="322" y="205" width="8" height="10" fill={`url(#${pinGradId})`} rx="2" />
            <rect x="322" y="225" width="8" height="10" fill={`url(#${pinGradId})`} rx="2" />
            <rect x="322" y="245" width="8" height="10" fill={`url(#${pinGradId})`} rx="2" />
            <rect x="322" y="265" width="8" height="10" fill={`url(#${pinGradId})`} rx="2" />
          </g>

          <g>
            <rect x="470" y="205" width="8" height="10" fill={`url(#${pinGradId})`} rx="2" />
            <rect x="470" y="225" width="8" height="10" fill={`url(#${pinGradId})`} rx="2" />
            <rect x="470" y="245" width="8" height="10" fill={`url(#${pinGradId})`} rx="2" />
            <rect x="470" y="265" width="8" height="10" fill={`url(#${pinGradId})`} rx="2" />
          </g>

          <text
            x="400"
            y="240"
            fontFamily="var(--font-display), sans-serif"
            fontSize="21"
            fontWeight="700"
            fill={`url(#${textGradId})`}
            textAnchor="middle"
            dominantBaseline="middle"
          >
            {chipText}
          </text>

          <circle cx="100" cy="100" r="5" fill="#142a21" />
          <circle cx="80" cy="180" r="5" fill="#142a21" />
          <circle cx="60" cy="260" r="5" fill="#142a21" />
          <circle cx="100" cy="350" r="5" fill="#142a21" />

          <circle cx="700" cy="90" r="5" fill="#142a21" />
          <circle cx="740" cy="160" r="5" fill="#142a21" />
          <circle cx="720" cy="250" r="5" fill="#142a21" />
          <circle cx="680" cy="340" r="5" fill="#142a21" />
        </svg>
      </div>
      <p className="tv-circuit-loader-status">{label}</p>
    </div>
  );
}
