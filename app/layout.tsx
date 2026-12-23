import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import './globals.css';

const archivo = localFont({
  src: './fonts/archivo-latin.woff2',
  variable: '--font-archivo',
  weight: '100 900',
  declarations: [{ prop: 'font-stretch', value: '62% 125%' }],
});
// Names such as Małgorzata Wiśniewska need these letters.
const archivoExtended = localFont({
  src: './fonts/archivo-latin-ext.woff2',
  variable: '--font-archivo-ext',
  weight: '100 900',
  declarations: [{ prop: 'font-stretch', value: '62% 125%' }],
  preload: false,
});
const mono = localFont({ src: './fonts/spline-sans-mono-latin.woff2', variable: '--font-mono', weight: '300 700' });

export const metadata: Metadata = {
  title: 'Backstop',
  description: 'Keeps webhooks from Stripe, Shopify and GitHub safe until your apps have them.',
};

export const viewport: Viewport = { themeColor: '#EDF1EF' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${archivo.variable} ${archivoExtended.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
