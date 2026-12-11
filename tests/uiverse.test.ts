import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return { format: 'module', shortCircuit: true, source: '' };
    }
    return nextLoad(url, context);
  },
});

const { CircuitLoader } = await import('../src/components/uiverse/CircuitLoader.tsx');
const { CornerButton } = await import('../src/components/uiverse/CornerButton.tsx');
const { GlassFeatureCard } = await import('../src/components/uiverse/GlassFeatureCard.tsx');
const { LandingPage } = await import('../src/components/LandingPage.tsx');

const UIVERSE_FILES: Array<{ files: string[]; credit: string; license: string }> = [
  {
    files: [
      'src/components/uiverse/CornerButton.tsx',
      'src/components/uiverse/CornerButton.css',
    ],
    credit: 'From Uiverse.io by dexter-st - https://uiverse.io/dexter-st/chatty-bear-80',
    license: 'MIT License, Copyright (c) dexter-st',
  },
  {
    files: [
      'src/components/uiverse/CircuitLoader.tsx',
      'src/components/uiverse/CircuitLoader.css',
    ],
    credit: 'From Uiverse.io by Vosoone - https://uiverse.io/Vosoone/smooth-penguin-53',
    license: 'MIT License, Copyright (c) Vosoone (Vosoone)',
  },
  {
    files: [
      'src/components/uiverse/GlassFeatureCard.tsx',
      'src/components/uiverse/GlassFeatureCard.css',
    ],
    credit: 'From Uiverse.io by SteveBloX - https://uiverse.io/SteveBloX/dangerous-warthog-85',
    license: 'MIT License, Copyright (c) SteveBloX (SteveBloX)',
  },
  {
    files: [
      'src/components/AuthScreen.tsx',
      'src/components/uiverse/GlitchAuthForm.css',
    ],
    credit: 'From Uiverse.io by pharmacist-sabot - https://uiverse.io/pharmacist-sabot/funny-gecko-48',
    license: 'MIT License, Copyright (c) pharmacist-sabot (Suradet P150)',
  },
];

test('all four Uiverse components and companion stylesheets preserve exact creator credits and MIT notices', () => {
  const root = process.cwd();
  for (const entry of UIVERSE_FILES) {
    for (const rel of entry.files) {
      const content = fs.readFileSync(path.join(root, rel), 'utf8');
      const head = content.slice(0, 400);
      assert.ok(
        head.includes(entry.credit),
        `Expected top credit "${entry.credit}" in ${rel}`,
      );
      assert.ok(
        head.includes(entry.license),
        `Expected MIT license "${entry.license}" in ${rel}`,
      );
    }
  }
});

test('multiple CircuitLoader instances emit unique SVG gradient and trace IDs without collisions', () => {
  const markup = renderToStaticMarkup(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(CircuitLoader, { label: 'Loading documents…', compact: true, chipText: 'Vault' }),
      React.createElement(CircuitLoader, { label: 'Loading active grants…', compact: true, chipText: 'Grants' }),
    ),
  );

  const ids = [...markup.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(ids.length >= 8, `Expected at least 8 generated SVG IDs across 2 loaders, got ${ids.length}`);
  assert.equal(new Set(ids).size, ids.length, `Duplicate SVG IDs detected: ${ids.join(', ')}`);
  assert.ok(markup.includes('role="status"'));
  assert.ok(markup.includes('Loading documents…'));
  assert.ok(markup.includes('Loading active grants…'));
});

test('CornerButton hides decorative staggered letters and renders native <a> for links and <button> for actions', () => {
  const linkHtml = renderToStaticMarkup(
    React.createElement(CornerButton, {
      label: 'Create an account',
      tone: 'brass',
      href: '/register',
    }),
  );
  assert.ok(linkHtml.startsWith('<a '), 'Link CornerButton must render an anchor element');
  assert.ok(linkHtml.includes('aria-label="Create an account"'));
  assert.ok(linkHtml.includes('class="tv-corner-btn-inner" aria-hidden="true"'));

  const buttonHtml = renderToStaticMarkup(
    React.createElement(CornerButton, {
      label: 'Upload document',
      tone: 'pine',
      onClick: () => {},
    }),
  );
  assert.ok(buttonHtml.startsWith('<button '), 'Action CornerButton must render a native button element');
  assert.ok(buttonHtml.includes('type="button"'));
  assert.ok(buttonHtml.includes('aria-label="Upload document"'));
});

test('LandingPage renders continuous ambient backdrop and interactive glass feature cards', () => {
  const html = renderToStaticMarkup(
    React.createElement(LandingPage, {
      signedIn: false,
      onNavigate: () => {},
    }),
  );

  assert.ok(html.includes('motion-lower-stage'));
  assert.ok(html.includes('motion-ambient-traces'));
  assert.ok(html.includes('tv-glass-card'));
  assert.ok(html.includes('aria-label="Sign in"'));
  assert.ok(html.includes('aria-label="Get started"'));
  assert.ok(html.includes('aria-label="Create an account"'));
  assert.ok(html.includes('aria-label="See how it works"'));
  assert.ok(html.includes('Try in demo: Grant access'));
  assert.ok(html.includes('Try in demo: Review permissions'));
  assert.ok(html.includes('Try in demo: Revoke access'));

  const cardHtml = renderToStaticMarkup(
    React.createElement(GlassFeatureCard, {
      title: 'Set precise permissions',
      description: 'Preview or download.',
      icon: null,
      toneClass: 'moss',
      stepName: 'Grant access',
      onSelect: () => {},
    }),
  );
  assert.ok(cardHtml.includes('Set precise permissions'));
  assert.ok(cardHtml.includes('aria-label="Set precise permissions — Jump to Grant access example"'));
});

test('Uiverse CSS stylesheets are scoped with tv- prefixes and reduced-motion rules', () => {
  const root = process.cwd();
  for (const rel of [
    'src/components/uiverse/CornerButton.css',
    'src/components/uiverse/CircuitLoader.css',
    'src/components/uiverse/GlassFeatureCard.css',
    'src/components/uiverse/GlitchAuthForm.css',
  ]) {
    const css = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(css.includes('.tv-'), `Expected scoped .tv- classes in ${rel}`);
    assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'), `Expected reduced-motion rule in ${rel}`);
  }
});
