/*
 * From Uiverse.io by SteveBloX - https://uiverse.io/SteveBloX/dangerous-warthog-85
 * MIT License, Copyright (c) SteveBloX (SteveBloX)
 */

import type { PointerEventHandler, ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';
import './GlassFeatureCard.css';

interface GlassFeatureCardProps {
  title: string;
  description: string;
  icon: ReactNode;
  toneClass: string;
  stepName: string;
  onSelect: () => void;
  cardRef?: (el: HTMLButtonElement | null) => void;
  onPointerMove?: PointerEventHandler<HTMLButtonElement>;
  onPointerLeave?: PointerEventHandler<HTMLButtonElement>;
}

export function GlassFeatureCard({
  title,
  description,
  icon,
  toneClass,
  stepName,
  onSelect,
  cardRef,
  onPointerMove,
  onPointerLeave,
}: GlassFeatureCardProps) {
  return (
    <button
      ref={cardRef}
      type="button"
      className="tv-glass-card"
      onClick={onSelect}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      aria-label={`${title} — Jump to ${stepName} example`}
    >
      <span className={`motion-feature-icon ${toneClass}`} aria-hidden="true">
        {icon}
      </span>
      <h3>{title}</h3>
      <p>{description}</p>
      <span className="tv-glass-card-foot" aria-hidden="true">
        <span>Try in demo: {stepName}</span>
        <ArrowRight size={14} />
      </span>
    </button>
  );
}
