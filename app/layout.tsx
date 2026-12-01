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
export const viewport: Viewport = { themeColor: '#0f1c3f' };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${fontSans.variable} ${fontDisplay.variable}`}>
      <body>{children}</body>
    </html>
  );
}
