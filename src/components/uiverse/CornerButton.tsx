/*
 * From Uiverse.io by dexter-st - https://uiverse.io/dexter-st/chatty-bear-80
 * MIT License, Copyright (c) dexter-st
 */

import type { CSSProperties, MouseEventHandler, ReactNode } from 'react';
import './CornerButton.css';

const CORNER_PATH =
  'M11.4381 1L0 1V0L11.4381 1.78814e-07C12.6316 -2.98023e-07 13.7762 0.474106 14.6201 1.31802L27.1577 13.8555C28.0016 14.6995 28.4757 15.8441 28.4757 17.0375V28.4757H27.4757V17.0375C27.4757 16.1093 27.1069 15.219 26.4505 14.5627L13.913 2.02513C13.2566 1.36875 12.3664 1 11.4381 1Z';

interface BaseProps {
  label: string;
  tone?: 'brass' | 'pine' | 'outline' | 'secondary' | 'danger' | 'danger-solid';
  size?: 'default' | 'compact' | 'xs';
  ariaLabel?: string;
  fullWidth?: boolean;
  icon?: ReactNode;
  className?: string;
}

interface LinkCornerButtonProps extends BaseProps {
  href: string;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
  type?: never;
  disabled?: never;
}

interface NativeCornerButtonProps extends BaseProps {
  href?: undefined;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  type?: 'button' | 'submit' | 'reset';
  disabled?: boolean;
}

type CornerButtonProps = LinkCornerButtonProps | NativeCornerButtonProps;

function CornerDecorations() {
  return (
    <>
      <svg
        className="tv-corner-svg top left tv-rot-270"
        viewBox="0 0 29 29"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path fillRule="evenodd" d={CORNER_PATH} />
      </svg>
      <svg
        className="tv-corner-svg top right"
        viewBox="0 0 29 29"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path fillRule="evenodd" d={CORNER_PATH} />
      </svg>
      <svg
        className="tv-corner-svg bottom left tv-rot-180"
        viewBox="0 0 29 29"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path fillRule="evenodd" d={CORNER_PATH} />
      </svg>
      <svg
        className="tv-corner-svg bottom right tv-rot-90"
        viewBox="0 0 29 29"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path fillRule="evenodd" d={CORNER_PATH} />
      </svg>
    </>
  );
}

function StaggeredLabel({ label, icon }: { label: string; icon?: ReactNode }) {
  const letters = Array.from(label);
  const firstSpace = label.indexOf(' ');

  return (
    <span className="tv-corner-btn-inner" aria-hidden="true">
      {icon}
      <span className="tv-corner-txt">
        {letters.map((char, index) =>
          char === ' ' ? (
            <span key={index} className="tv-corner-space">
              {' '}
            </span>
          ) : (
            <span
              key={index}
              className={`tv-corner-letter${firstSpace !== -1 && index > firstSpace ? ' bold' : ''}`}
              style={{ '--i': index } as CSSProperties}
            >
              {char}
            </span>
          ),
        )}
      </span>
    </span>
  );
}

export function CornerButton(props: CornerButtonProps) {
  const {
    label,
    tone = 'pine',
    size = 'default',
    ariaLabel,
    fullWidth = false,
    icon,
    className = '',
  } = props;
  const classes = [
    'tv-corner-btn',
    fullWidth ? 'tv-corner-full' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  if (props.href !== undefined) {
    return (
      <a
        href={props.href}
        onClick={props.onClick}
        aria-label={ariaLabel ?? label}
        data-tone={tone}
        data-size={size}
        className={classes}
      >
        <StaggeredLabel label={label} icon={icon} />
        <CornerDecorations />
      </a>
    );
  }

  return (
    <button
      type={props.type ?? 'button'}
      disabled={props.disabled}
      onClick={props.onClick}
      aria-label={ariaLabel ?? label}
      data-tone={tone}
      data-size={size}
      className={classes}
    >
      <StaggeredLabel label={label} icon={icon} />
      <CornerDecorations />
    </button>
  );
}
