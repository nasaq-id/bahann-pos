import localFont from 'next/font/local'

/**
 * Landing page type: Barlow, a grotesk drawn after California licence plates and highway signs, which suits a page
 * about motorbikes and the plate number on every service note. Barlow Condensed sets the headings, Barlow the text.
 * Served from the repo (Fontsource 5.3.0 latin files, SIL Open Font License, see fonts/OFL.txt) rather than fetched
 * from Google at build time: Google sometimes answers with a font URL the bundler cannot read, which failed builds.
 */
export const landingFont = localFont({
  src: [
    { path: './fonts/barlow-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: './fonts/barlow-latin-500-normal.woff2', weight: '500', style: 'normal' },
    { path: './fonts/barlow-latin-600-normal.woff2', weight: '600', style: 'normal' },
  ],
  display: 'swap',
})

export const landingDisplayFont = localFont({
  src: [
    { path: './fonts/barlow-condensed-latin-600-normal.woff2', weight: '600', style: 'normal' },
    { path: './fonts/barlow-condensed-latin-700-normal.woff2', weight: '700', style: 'normal' },
  ],
  display: 'swap',
  variable: '--font-landing-display',
})
