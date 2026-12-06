import { describe, expect, it } from 'vitest'
import { annotateHtml } from '../worker-reading/src/annotate'
import { savedHref } from '../src/lib/reading'

// 2026-01-01 00:00:00 UTC, for the banner's "saved …" date.
const NEW_YEAR = 1767225600

describe('annotateHtml', () => {
  it('injects <base> after <head> and the banner after <body>', () => {
    const out = annotateHtml(
      '<!doctype html><html><head><title>x</title></head><body><p>hi</p></body></html>',
      'https://example.com/a',
      0,
    )
    expect(out).toContain('<head><base href="https://example.com/a">')
    expect(out).toContain('<body><div id="cailinpitt-archive-banner"')
    expect(out).toContain('original page</a>')
    // The original markup is untouched.
    expect(out).toContain('<title>x</title>')
    expect(out).toContain('<p>hi</p>')
  })

  it('shows the save date in the banner', () => {
    const out = annotateHtml('<html><head></head><body></body></html>', 'https://example.com/a', NEW_YEAR)
    expect(out).toContain('saved January 1, 2026')
  })

  it('shifts the save date by the site timezone offset', () => {
    // 2025-12-31 23:00 UTC is 2026-01-01 01:00 at UTC+2 — the offset crosses the date.
    const html = '<html><head></head><body></body></html>'
    const url = 'https://example.com/a'
    const at = 1767222000
    expect(annotateHtml(html, url, at, 0)).toContain('saved December 31, 2025')
    expect(annotateHtml(html, url, at, 7200)).toContain('saved January 1, 2026')
  })

  it('puts <base> after the doctype and the banner after <base> when there is no head or body', () => {
    const out = annotateHtml('<!doctype html><p>hi</p>', 'https://example.com/a', 0)
    expect(out).toContain('<!doctype html><base href="https://example.com/a">')
    expect(out).toContain('<base href="https://example.com/a"><div id="cailinpitt-archive-banner"')
  })

  it('starts with <base> when there is no doctype, head, or body', () => {
    const out = annotateHtml('<p>hi</p>', 'https://example.com/a', 0)
    expect(out.startsWith('<base href="https://example.com/a">')).toBe(true)
  })

  it('omits <base> and the original link when the url is unknown', () => {
    const out = annotateHtml('<html><head></head><body></body></html>', null, 0)
    expect(out).not.toContain('<base')
    expect(out).not.toContain('original page')
    expect(out).toContain('<body><div id="cailinpitt-archive-banner"')
  })

  it('escapes the url in <base> and the banner link', () => {
    const out = annotateHtml('<html><head></head><body></body></html>', 'https://example.com/a?x=1&y=2', 0)
    expect(out).toContain('<base href="https://example.com/a?x=1&amp;y=2">')
  })

  it('returns empty input unchanged', () => {
    expect(annotateHtml('', 'https://example.com/a', 0)).toBe('')
  })
})

describe('savedHref', () => {
  it('links a live page to the original url', () => {
    expect(savedHref({ id: 'abc', url: 'https://example.com/a' })).toBe('https://example.com/a')
  })

  it('links a dead page to the first-party archive when one exists', () => {
    const href = savedHref({ id: 'abc123', url: 'https://example.com/a', dead: true, archivedAt: NEW_YEAR })
    expect(href).toMatch(/^https?:\/\/[^/]+\/archive\/abc123$/)
    expect(href).not.toBe('https://example.com/a')
  })

  it('links a dead page to the Wayback snapshot when there is no first-party copy', () => {
    const wayback = 'https://web.archive.org/web/2026/https://example.com/a'
    expect(savedHref({ id: 'abc', url: 'https://example.com/a', dead: true, archiveUrl: wayback })).toBe(wayback)
  })

  it('prefers the first-party copy over the Wayback snapshot', () => {
    const href = savedHref({
      id: 'abc',
      url: 'https://example.com/a',
      dead: true,
      archivedAt: NEW_YEAR,
      archiveUrl: 'https://web.archive.org/web/2026/https://example.com/a',
    })
    expect(href).toMatch(/\/archive\/abc$/)
  })

  it('falls back to the original url when a dead page has no copy at all', () => {
    expect(savedHref({ id: 'abc', url: 'https://example.com/a', dead: true })).toBe('https://example.com/a')
  })
})
