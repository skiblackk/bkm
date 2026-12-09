import type { Metadata, Viewport } from 'next';
import { fontDisplay, fontSans } from '@/lib/fonts';
import './globals.css';

export const metadata: Metadata = {
  title: 'BKM Associates | Operations Control Room',
  description: 'A focused internal control room for BKM Audit, Tax and Advisory delivery.',
  // The manifest is what lets BKM be installed on a laptop or phone, which is
  // a precondition for alerts that arrive while the browser is closed.
  manifest: '/manifest.webmanifest',
  icons: { icon: '/brand/bkm-icon-192.png', apple: '/brand/bkm-icon-192.png' },
};
/* `viewportFit: 'cover'` is what makes env(safe-area-inset-*) report real
 * numbers on an iPhone. Without it the bottom navigation sat under the home
 * indicator and the top bar under the status bar. `maximumScale` stays unset so
 * the page can still be pinch-zoomed: a phone user reading a small table needs
 * that more than they need a fixed scale. */
export const viewport: Viewport = {
  themeColor: '#0f1c3f',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${fontSans.variable} ${fontDisplay.variable}`}>
      <body>{children}</body>
    </html>
  );
}
