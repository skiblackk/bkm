import type { Config } from 'tailwindcss';
const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: { extend: {
    colors: {
      // Single source of truth: the CSS custom properties in globals.css, so the
      // rest of the app (which still uses text-navy, border-line, bg-canvas)
      // inherits the new palette instead of fighting it.
      ink: 'var(--ink)', canvas: 'var(--canvas)', 'canvas-sunk': 'var(--canvas-sunk)',
      panel: 'var(--panel)', line: 'var(--line)', 'line-strong': 'var(--line-strong)',
      navy: 'var(--navy)', 'navy-deep': 'var(--navy-deep)', gold: 'var(--gold)', 'gold-soft': 'var(--gold-soft)',
      teal: { 50: '#f4f7f7', 100: '#e6edec', 500: '#1f7468', 600: '#1a6459', 700: '#14544e' },
      amber: 'var(--amber)', danger: 'var(--danger)',
    },
    fontFamily: {
      sans: ['var(--font-sans)', 'Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      display: ['var(--font-display)', 'ui-serif', 'Georgia', 'serif'],
    },
    boxShadow: { panel: 'var(--lift-1)', deep: 'var(--lift-3)', raise: 'var(--lift-2)' },
  } },
  plugins: [],
};
export default config;
