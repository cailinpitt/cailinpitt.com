// Annotate a stored HTML copy so it reads on its own: a <base> so root-relative
// urls resolve against the original site, and a banner saying what this is.
//
// Kept free of worker bindings so tests can import it (see canonical.ts). The
// fetch/store/serve logic that calls into this lives in archive.ts.

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const dateFmt = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

/** "August 8, 2026" in the site's local calendar (the TZ_OFFSET_SECONDS shift). */
function savedLabel(savedAt: number, offsetSeconds: number): string {
  if (!savedAt) return ''
  const shifted = new Date((savedAt + offsetSeconds) * 1000)
  return Number.isNaN(shifted.getTime()) ? '' : dateFmt.format(shifted)
}

/**
 * Make a stored copy readable on its own: a <base> so root-relative urls
 * resolve against the original site, and a banner saying what this is. String
 * surgery, not a parser — a copy that resists the insertions is served as-is
 * rather than dropped.
 */
export function annotateHtml(
  html: string,
  url: string | null,
  savedAt: number,
  offsetSeconds = 0,
): string {
  if (!html) return html

  const when = savedLabel(savedAt, offsetSeconds)
  const original = url
    ? ` · <a href="${escapeHtml(url)}" style="text-decoration:underline">original page</a>`
    : ''
  const banner =
    `<div id="cailinpitt-archive-banner" ` +
    `style="font:14px/1.5 system-ui,-apple-system,sans-serif;background:#f7f6f3;` +
    `border-bottom:1px solid #e4e2dc;padding:10px 16px;color:#6b675f">` +
    `<strong style="color:#3d3a34">Archived copy</strong>` +
    (when ? ` — saved ${when}` : '') +
    original +
    `</div>`

  let out = html

  // <base> goes right after <head …> (it must be the first thing in head).
  const base = url ? `<base href="${escapeHtml(url)}">` : ''
  const head = out.match(/<head[^>]*>/i)
  if (head && head.index !== undefined) {
    const at = head.index + head[0].length
    out = out.slice(0, at) + base + out.slice(at)
  } else if (base) {
    // No <head>: after the doctype if there is one, else at the very start.
    const doctype = out.match(/^<!doctype[^>]*>/i)
    const at = doctype ? doctype[0].length : 0
    out = out.slice(0, at) + base + out.slice(at)
  }

  // Banner at the top of <body>, or right after the <base> when there is none.
  const body = out.match(/<body[^>]*>/i)
  if (body && body.index !== undefined) {
    const at = body.index + body[0].length
    out = out.slice(0, at) + banner + out.slice(at)
  } else {
    const b = out.match(/<base[^>]*>/i)
    if (b && b.index !== undefined) {
      const at = b.index + b[0].length
      out = out.slice(0, at) + banner + out.slice(at)
    } else {
      out = banner + out
    }
  }

  return out
}
