/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.php'],
  theme: {
    fontFamily: {
      sans: ['DM Sans', 'system-ui', 'sans-serif'],
      mono: ['"IBM Plex Mono"', 'monospace'],
    },
    extend: {
      colors: {
        zinc: {
          100: '#f4f2ec', 200: '#dbe2e7', 300: '#c5d0d9', 400: '#afbdca',
          500: '#9baebd', 600: '#718898', 700: '#425565', 800: '#304151',
          900: '#141f2a', 925: '#1a2835', 950: '#101923',
        },
        copper: {
          300: '#ffccae', 400: '#ffad79', 500: '#ec965d', 600: '#b55324',
          700: '#a24820', 800: '#893d1e', 900: '#71351f', 950: '#42271c',
        },
      },
    },
  },
};
