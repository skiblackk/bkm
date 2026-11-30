import localFont from 'next/font/local';

/**
 * Two typefaces, self-hosted.
 *
 * The dashboard used the system UI stack, which reads as "internal tool" on a
 * Windows machine and as "different product" on a Mac. A serif for headings and
 * Inter for everything else is most of the difference between plain and
 * considered: the serif carries authority, Inter keeps dense figures legible at
 * 11px, and neither depends on the viewer's machine or a third-party CDN.
 *
 * Newsreader is the display face because it has a restrained, editorial voice
 * that suits an audit practice — closer to a printed report than to a SaaS
 * landing page. Inter is the same typeface the rest of the app already assumed.
 */
export const fontSans = localFont({
  src: './../app/fonts/inter-latin.woff2',
  variable: '--font-sans',
  weight: '300 700',
  display: 'swap',
  fallback: ['ui-sans-serif', 'system-ui', 'Segoe UI', 'Helvetica Neue', 'Arial', 'sans-serif'],
});

export const fontDisplay = localFont({
  src: [
    { path: './../app/fonts/newsreader-latin.woff2', weight: '300 600', style: 'normal' },
    { path: './../app/fonts/newsreader-latin-italic.woff2', weight: '300 500', style: 'italic' },
  ],
  variable: '--font-display',
  display: 'swap',
  fallback: ['ui-serif', 'Georgia', 'Cambria', 'Times New Roman', 'serif'],
});
