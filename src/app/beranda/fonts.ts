import localFont from 'next/font/local'

/**
 * Store home page typeface, the one the Laku POS landing page used before 7 Dec 2026: DM Sans, a geometric grotesk
 * for the large display type and labels. Served from the repo (the variable Latin file from Google Fonts, v17, SIL Open Font License, see fonts/OFL.txt) rather than fetched from
 * Google at build time: Google sometimes answers with a font URL the bundler cannot read, which failed builds.
 */
export const landingFont = localFont({
  src: [{ path: './fonts/dm-sans-latin.woff2', weight: '400 700', style: 'normal' }],
  display: 'swap',
})
