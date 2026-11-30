/** @type {import('tailwindcss').Config} */
// Palette values live in src/assets/input.css (:root, as space-separated RGB
// channels). Tailwind only maps semantic names onto them, so opacity
// modifiers like bg-raised/60 keep working.
const token = (name) => `rgb(var(--c-${name}) / <alpha-value>)`;

module.exports = {
  content: ['./src/**/*.php'],
  theme: {
    fontFamily: {
      sans: ['DM Sans', 'system-ui', 'sans-serif'],
      mono: ['"IBM Plex Mono"', 'monospace'],
    },
    extend: {
      colors: {
        // surfaces
        canvas: token('canvas'),
        sunken: token('sunken'),
        panel: token('panel'),
        raised: token('raised'),
        'raised-hover': token('raised-hover'),
        chip: token('chip'),
        // borders
        edge: token('edge'),
        'edge-strong': token('edge-strong'),
        'edge-hover': token('edge-hover'),
        // text
        ink: token('ink'),
        'ink-soft': token('ink-soft'),
        'ink-dim': token('ink-dim'),
        muted: token('muted'),
        subtle: token('subtle'),
        faint: token('faint'),
        // copper accent
        'accent-pale': token('accent-pale'),
        'accent-bright': token('accent-bright'),
        accent: token('accent'),
        'accent-strong': token('accent-strong'),
        'accent-solid': token('accent-solid'),
        'accent-deep': token('accent-deep'),
        'accent-wash': token('accent-wash'),
      },
    },
  },
};
