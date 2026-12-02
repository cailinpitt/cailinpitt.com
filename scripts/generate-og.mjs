#!/usr/bin/env node
// Generate the Open Graph card for every prerendered page into dist/og/. Runs after
// `npm run build` (part of the "postbuild" script), alongside the sitemap and llms.txt.
//
//   npm run og                 # render every card (what postbuild does)
//   npm run og -- --only /blog/2021/8/8/ebikes-completely-changed-how-i-get-around
//   npm run og -- --out .og-preview   # render somewhere other than dist/, to look at
//
// Like the sitemap script, this reads the *built* HTML rather than re-deriving the
// site's content: each page's <Seo> already emits the title and description, plus a
// <meta name="og-card"> hint carrying the things only the page knows (its kicker, its
// date/reading-time line, and the photo to use as a background). So the card copy can
// never drift from the copy in the page's own tags.
//
// Two layouts, both 1200x630 (see src/components/Seo.tsx for where they're linked):
//   - photo: pages with a photograph — full-bleed image under an ink scrim.
//   - paper: everything else — the site's paper/ink palette, clay spine, hairline rules.
//
// A page that names its own og:image is skipped entirely: it has a card already
// and doesn't want a generated one. That is how the ~500 photo permalinks stay
// cheap — each of those shares the photograph itself, so rendering a card apiece
// would be most of a deploy for no gain.
//
// The ~360 /listening period pages do the same, pointing at /og/listening.jpg.
// At ~1 card/second they were adding ~6 minutes to every build for URLs nobody
// shares. See LISTENING_OG_CARD in src/lib/listening.ts. The six wrapped pages
// are excluded from that and still render their own, in a third layout — see
// wrappedCard() — that carries the page's colours and the year's numbers.

import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { W, H, loadFonts, el, row, col, text, fitSize, clampText, renderCard } from './og-shared.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
import { localImagePath } from './paths.mjs'
const DIST = path.join(ROOT, 'dist')
const SITE_NAME = 'Cailin Pitt'
const SITE_HOST = 'cailinpitt.com'

const args = process.argv.slice(2)
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null
const outDir = args.includes('--out')
  ? path.resolve(ROOT, args[args.indexOf('--out') + 1])
  : path.join(DIST, 'og')

// Straight from src/styles/global.css — the light theme, since a card has no theme
// of its own and paper reads better than ink in a feed.
const C = {
  bg: '#faf8f4',
  fg: '#1b1a17',
  muted: '#766f64',
  rule: '#e5dfd5',
  accent: '#b34a26',
}

const fonts = await loadFonts()

const KICKER = { fontFamily: 'Sans', fontSize: 19, fontWeight: 500, letterSpacing: 2.6, textTransform: 'uppercase' }
const META = { fontFamily: 'Sans', fontSize: 21, letterSpacing: 0.2 }
const TITLE = { fontFamily: 'Serif', fontWeight: 600, lineHeight: 1.12, letterSpacing: -0.5 }
const DEK = { fontFamily: 'Serif', fontSize: 27, lineHeight: 1.45 }

/** Paper card: clay spine bleeding off the left edge, hairline rules top and bottom. */
function paperCard({ title, dek, kicker, meta }) {
  const size = fitSize(title, 960, 3, 74, 40)
  return row({ width: W, height: H, background: C.bg },
    row({ width: 14, height: H, background: C.accent }),
    col({ flex: 1, padding: '46px 56px 42px 52px' },
      row({ justifyContent: 'space-between', alignItems: 'center', borderBottom: `1px solid ${C.rule}`, paddingBottom: 20 },
        text({ ...KICKER, color: C.fg }, SITE_NAME),
        text({ ...KICKER, color: C.accent }, kicker)),
      col({ flex: 1, justifyContent: 'center' },
        text({ ...TITLE, fontSize: size, color: C.fg }, title),
        dek ? text({ ...DEK, color: C.muted, marginTop: 22 }, clampText(dek, 120)) : null),
      // Pages with nothing to date (the section indexes) put the domain on the left
      // rather than leaving a lone item hanging off the right edge.
      row({ justifyContent: 'space-between', alignItems: 'center', borderTop: `1px solid ${C.rule}`, paddingTop: 20 },
        text({ ...META, color: C.muted }, meta ?? SITE_HOST),
        meta ? text({ ...META, color: C.muted }, SITE_HOST) : null))
  )
}

/** Photo card: the same furniture, over a full-bleed photograph darkened by a scrim. */
function photoCard({ title, kicker, meta, src }) {
  const size = fitSize(title, 1000, 3, 68, 38)
  return col({ width: W, height: H, position: 'relative' },
    el('img', { position: 'absolute', top: 0, left: 0, width: W, height: H, objectFit: 'cover' }, undefined),
    col({ position: 'absolute', top: 0, left: 0, width: W, height: H,
      background: 'linear-gradient(to top, rgba(12,11,10,0.93) 14%, rgba(12,11,10,0.58) 50%, rgba(12,11,10,0.18) 100%)' }),
    col({ position: 'absolute', top: 0, left: 0, width: W, height: H, padding: '46px 56px 44px', justifyContent: 'space-between' },
      row({ justifyContent: 'space-between', alignItems: 'center' },
        text({ ...KICKER, color: '#ffffff' }, SITE_NAME),
        text({ ...KICKER, color: '#f0b48a' }, kicker)),
      col({},
        text({ ...TITLE, fontSize: size, color: '#ffffff' }, title),
        row({ alignItems: 'center', marginTop: 22 },
          row({ width: 44, height: 3, background: C.accent, marginRight: 18 }),
          text({ ...META, color: 'rgba(255,255,255,0.85)' }, meta ?? SITE_HOST))))
  )
}

// --- the wrapped card ---------------------------------------------------------
// /listening/wrapped/<year> gets the page's own look rather than paper: navy, a
// tilted rainbow year, the sunburst and squiggle, and the year's numbers as
// stickers. Colours mirror the .wf-* palettes in src/styles/global.css.

const LISTENING_API = process.env.LISTENING_API ?? 'https://listening.cailinpitt.com'
const RAINBOW = 'linear-gradient(100deg, #ff4fa3 0%, #ff6b2c 35%, #ffd21f 65%, #3ad8a0 100%)'

const svgUri = (svg) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
const img = (src, style) => ({ type: 'img', props: { src, style: { position: 'absolute', ...style } } })

const BURST = svgUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">${Array.from(
    { length: 16 },
    (_, i) => `<rect x="96" y="4" width="8" height="60" rx="4" fill="#ff4fa3" transform="rotate(${i * 22.5} 100 100)"/>`,
  ).join('')}<circle cx="100" cy="100" r="30" fill="#ff4fa3"/></svg>`,
)
const SQUIGGLE = svgUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><path d="M5 60 Q 25 10, 45 60 T 85 60 T 125 60 T 165 60 T 205 60" fill="none" stroke="#c6ff3d" stroke-width="14" stroke-linecap="round"/></svg>`,
)
const DOTS = svgUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">${Array.from(
    { length: 16 },
    (_, i) => `<circle cx="${25 + (i % 4) * 50}" cy="${25 + Math.floor(i / 4) * 50}" r="10" fill="#ffe45c"/>`,
  ).join('')}</svg>`,
)

/**
 * The year's blob: the baked copy for a finished year, else the API (the current year
 * isn't baked). Null when neither answers — the card then goes out without stickers
 * rather than failing a deploy.
 */
async function loadYear(year) {
  for (const dir of [path.join(DIST, 'listening-data'), path.join(ROOT, 'public', 'listening-data')]) {
    const file = path.join(dir, 'y', `${year}.json`)
    if (existsSync(file)) return JSON.parse(await readFile(file, 'utf8'))
  }
  try {
    const res = await fetch(`${LISTENING_API}/p/y/${year}.json`, { signal: AbortSignal.timeout(10_000) })
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

const fmt = (n) => Math.round(n).toLocaleString('en-US')

/** Up to three stickers, in the order the story tells them. */
function wrappedStickers(stats) {
  if (!stats || !(stats.scrobbles > 0)) return []
  const out = []
  const minutes = stats.listening?.seconds ? stats.listening.seconds / 60 : 0
  out.push(minutes > 0 ? `${fmt(minutes)} minutes` : `${fmt(stats.scrobbles)} plays`)
  const top = stats.top?.artists?.[0]?.name
  if (top) out.push(`${clampText(top, 26)} on top`)
  if (stats.discovery?.artists > 0) out.push(`${fmt(stats.discovery.artists)} new artists`)
  return out
}

const STICKER_COLOURS = [
  { bg: '#ff4fa3', fg: '#1a0b2e', tilt: -2.5 },
  { bg: '#c6ff3d', fg: '#14123a', tilt: 1.8 },
  { bg: '#ffe45c', fg: '#1a0b2e', tilt: -1.2 },
]

function wrappedCard({ year, stickers }) {
  return col({ width: W, height: H, position: 'relative', background: '#14123a', overflow: 'hidden' },
    img(BURST, { width: 460, height: 460, top: -150, right: -130 }),
    img(SQUIGGLE, { width: 300, height: 180, bottom: 40, right: -40 }),
    // Bottom right, in the empty corner under the stickers — anywhere higher hits the type.
    img(DOTS, { width: 104, height: 104, bottom: 22, right: 330 }),
    col({ position: 'absolute', top: 0, left: 0, width: W, height: H, padding: '48px 60px 46px', justifyContent: 'space-between' },
      row({},
        text({ fontFamily: 'Sans', fontWeight: 800, fontSize: 20, letterSpacing: 2.6, textTransform: 'uppercase',
          color: '#14123a', background: '#ffffff', borderRadius: 999, padding: '8px 20px' }, `${SITE_NAME} · Listening`)),
      col({},
        row({ alignItems: 'flex-end' },
          text({ fontFamily: 'Sans', fontWeight: 900, fontSize: 250, lineHeight: 0.86, letterSpacing: -14,
            backgroundImage: RAINBOW, backgroundClip: 'text', color: 'transparent', transform: 'rotate(-3deg)',
            padding: '0 10px' }, year),
          text({ fontFamily: 'Sans', fontWeight: 900, fontSize: 96, lineHeight: 1, letterSpacing: -4,
            color: '#ffffff', marginLeft: 22, marginBottom: 14 }, 'wrapped')),
        row({ marginTop: 34, gap: 16 },
          ...stickers.map((label, i) => {
            const c = STICKER_COLOURS[i % STICKER_COLOURS.length]
            return text({ fontFamily: 'Sans', fontWeight: 900, fontSize: 32, letterSpacing: -0.5,
              background: c.bg, color: c.fg, borderRadius: 18, padding: '12px 22px',
              transform: `rotate(${c.tilt}deg)` }, label)
          }))),
      text({ fontFamily: 'Sans', fontWeight: 500, fontSize: 21, color: 'rgba(255,255,255,0.75)' },
        `${SITE_HOST}/listening/wrapped/${year}`))
  )
}

// satori wants `src` as a prop on the <img> itself, which the `el` helper above
// reserves for style; setting it after the tree is built keeps that helper simple.
function setImageSrc(node, src) {
  if (node?.type === 'img') node.props.src = src
  const kids = node?.props?.children
  if (Array.isArray(kids)) kids.forEach((k) => setImageSrc(k, src))
  else if (kids && typeof kids === 'object') setImageSrc(kids, src)
  return node
}

/**
 * A photo, pre-cropped to the card and inlined as a data URI.
 *
 * Images live in R2, not the repo, so the build fetches them — but a local checkout
 * usually has working copies under images, which are used first. Cropping here
 * rather than letting satori do it keeps the SVG (and the memory it costs) small.
 */
const photoCache = new Map()
async function loadPhoto(url) {
  if (photoCache.has(url)) return photoCache.get(url)
  const promise = (async () => {
    const local = url.replace(/^https?:\/\/[^/]+/, '')
    const localFile = localImagePath(local)
    let input
    if (local.startsWith('/images/') && existsSync(localFile)) {
      input = localFile
    } else {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
      input = Buffer.from(await res.arrayBuffer())
    }
    const buf = await sharp(input)
      .resize(W, H, { fit: 'cover', position: 'attention' })
      .jpeg({ quality: 78 })
      .toBuffer()
    return `data:image/jpeg;base64,${buf.toString('base64')}`
  })()
  photoCache.set(url, promise)
  return promise
}

/**
 * Section label for pages that don't name one themselves.
 *
 * Only the routes whose label *isn't* their own name are listed; everything else
 * falls back to the first path segment, title-cased. That way a page added later
 * gets a correct kicker without anyone remembering to come back here — which is
 * exactly what went wrong when this ended in a bare `return 'Photographs'` and
 * /now, /uses, /guestbook, and /privacy all quietly claimed to be photography.
 */
function kickerFor(route) {
  if (route === '/') return 'Portfolio'
  if (route.startsWith('/blog')) return 'Writing'
  if (route.startsWith('/photos')) return 'Photographs'

  const segment = route.split('/').filter(Boolean)[0]
  if (!segment) return 'Portfolio'
  return segment
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

// --- reading the built pages ------------------------------------------------

async function htmlFiles(dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'assets' || entry.name === 'og' || entry.name.startsWith('static-loader')) continue
      out.push(...(await htmlFiles(p)))
    } else if (entry.name.endsWith('.html')) {
      out.push(p)
    }
  }
  return out
}

function toRoute(file) {
  const rel = path.relative(DIST, file).split(path.sep).join('/').replace(/\.html$/, '').replace(/(^|\/)index$/, '$1')
  const clean = '/' + rel.replace(/^\//, '')
  return clean === '/' ? '/' : clean.replace(/\/$/, '')
}

/** Mirrors ogCardPath() in src/components/Seo.tsx — the two must agree. */
const cardFile = (route) => (route === '/' ? 'index' : route.replace(/^\//, '')) + '.jpg'

const decodeEntities = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

const metaContent = (html, attr, name) => {
  const re = new RegExp(`<meta[^>]+${attr}="${name}"[^>]+content="([^"]*)"`, 'i')
  const alt = new RegExp(`<meta[^>]+content="([^"]*)"[^>]+${attr}="${name}"`, 'i')
  const m = html.match(re) ?? html.match(alt)
  return m ? decodeEntities(m[1]) : undefined
}

function cardSpec(html, route) {
  const fullTitle = metaContent(html, 'property', 'og:title') ?? metaContent(html, 'name', 'twitter:title')
  if (!fullTitle) return null
  // Pages that bring their own image — see the header.
  const image = metaContent(html, 'property', 'og:image')
  if (image && !image.includes(`/og/${cardFile(route)}`)) return null
  // <Seo> appends the site name to every title but the home page's.
  const title = fullTitle.replace(new RegExp(`\\s+—\\s+${SITE_NAME}$`), '')
  const hint = JSON.parse(metaContent(html, 'name', 'og-card') ?? '{}')
  return {
    title,
    dek: metaContent(html, 'property', 'og:description'),
    kicker: hint.kicker ?? kickerFor(route),
    meta: hint.meta,
    photo: hint.photo,
    layout: hint.layout,
    year: hint.year,
  }
}

async function render(spec) {
  if (spec.layout === 'wrapped' && spec.year) {
    return renderCard(wrappedCard({ year: spec.year, stickers: wrappedStickers(await loadYear(spec.year)) }), fonts)
  }
  let node
  if (spec.photo) {
    try {
      node = setImageSrc(photoCard(spec), await loadPhoto(spec.photo))
    } catch (err) {
      // A missing or unfetchable photo is not worth failing a deploy over — the
      // paper card says the same thing.
      console.warn(`  ! photo unavailable (${spec.photo}): ${err.message} — using the paper card`)
    }
  }
  return renderCard(node ?? paperCard(spec), fonts)
}

async function main() {
  if (!existsSync(DIST)) {
    console.error('✗ No dist/ — run `npm run build` first.')
    process.exit(1)
  }
  const files = (await htmlFiles(DIST)).sort()
  let written = 0
  let photos = 0
  for (const file of files) {
    const route = toRoute(file)
    if (only && route !== only) continue
    const spec = cardSpec(await readFile(file, 'utf8'), route)
    if (!spec) continue
    const out = path.join(outDir, cardFile(route))
    await mkdir(path.dirname(out), { recursive: true })
    await writeFile(out, await render(spec))
    if (spec.photo) photos += 1
    written += 1
  }
  const where = path.relative(ROOT, outDir)
  console.log(
    `✓ ${written} og cards in ${where}/ (${photos} over photographs, ${files.length - written} pages skipped)`,
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
