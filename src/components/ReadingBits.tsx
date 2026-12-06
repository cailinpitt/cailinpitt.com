// Presentational pieces for /reading. Kept out of the page file so the two card
// shapes — a book and an article — stay easy to read side by side.

import { useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { formatTime } from '../lib/datetime'
import type { Mention } from '../lib/mentions'
import { readingMinutes } from '../lib/posts'
import {
  faviconUrl,
  formatBookDate,
  hardcoverUrl,
  hostOf,
  readingImage,
  savedHref,
  stars,
  titleFromUrl,
  type Article,
  type Book,
  type Link,
} from '../lib/reading'

function BookCoverArt({ src }: { src: string | null }) {
  if (!src) {
    return (
      <span className="book-cover book-cover-placeholder" aria-hidden="true">
        📖
      </span>
    )
  }
  return <img src={src} alt="" className="book-cover" loading="lazy" decoding="async" />
}

export function BookCard({ book, dateLabel }: { book: Book; dateLabel: 'started' | 'finished' }) {
  const href = hardcoverUrl(book)
  const rating = stars(book.rating)
  const date = formatBookDate(dateLabel === 'started' ? book.startedAt : book.finishedAt)

  const inner = (
    <>
      {/* alt="": title is right beside it, no need to announce the book twice. */}
      <BookCoverArt src={readingImage(book.cover)} />
      <span className="book-meta">
        <span className="book-title">{book.title}</span>
        {book.authors && <span className="book-author">{book.authors}</span>}
        {rating && (
          <span className="book-rating" aria-label={`Rated ${book.rating} out of 5`}>
            {rating}
          </span>
        )}
        {date && (
          <span className="book-date">
            {dateLabel === 'started' ? 'Started' : 'Finished'} {date}
          </span>
        )}
      </span>
    </>
  )

  return (
    <li className="book-card">
      {href ? (
        <a className="book-link" href={href} target="_blank" rel="noopener noreferrer">
          {inner}
        </a>
      ) : (
        <span className="book-link">{inner}</span>
      )}
    </li>
  )
}

// Below this a count is more likely a paywall teaser than the article.
const MIN_ARTICLE_WORDS = 250

// "archived" whether the copy is first-party (this site) or on the Wayback
// Machine — the badge says the link was rescued, not where the copy lives.
function RotBadge({
  item,
}: {
  item: { dead?: boolean; archivedAt?: number | null; archiveUrl?: string | null }
}) {
  if (!item.dead) return null
  if (item.archivedAt) {
    return (
      <span className="rot-badge" title="The original page is gone; this opens the archived copy on this site">
        archived
      </span>
    )
  }
  return item.archiveUrl ? (
    <span className="rot-badge" title="The original page is gone; this opens the Wayback Machine copy">
      archived
    </span>
  ) : (
    <span className="rot-badge is-dead" title="The original page is gone and no archived copy was found">
      dead link
    </span>
  )
}

function Mentions({ mentions }: { mentions?: Mention[] }) {
  if (!mentions?.length) return null
  return (
    <p className="saved-mentions">
      Written about in{' '}
      {mentions.map((mention, i) => (
        <span key={mention.path}>
          {i > 0 && (i === mentions.length - 1 ? ' and ' : ', ')}
          <RouterLink to={mention.path}>{mention.title}</RouterLink>
        </span>
      ))}
    </p>
  )
}

// No og:image, or one that won't load: the site's favicon and hostname on a
// tinted tile, so a card without art still says where it's from.
function ArticleShot({ article }: { article: Article }) {
  const src = readingImage(article.image)
  const [failed, setFailed] = useState(false)

  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        className="article-image"
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
      />
    )
  }
  return (
    <span className="article-image article-placeholder" aria-hidden="true">
      <Favicon url={article.url} className="article-placeholder-icon" fallback="📰" />
      <span className="article-placeholder-host">{hostOf(article.url)}</span>
    </span>
  )
}

export function ArticleCard({ article, mentions }: { article: Article; mentions?: Mention[] }) {
  const minutes =
    article.words && article.words >= MIN_ARTICLE_WORDS ? readingMinutes(article.words) : null
  return (
    <li className="article-card">
      <a
        className="article-link"
        href={savedHref(article)}
        target="_blank"
        rel="noopener noreferrer"
      >
        <span className="article-shot">
          <ArticleShot article={article} />
        </span>
        <span className="article-meta">
          <span className="article-title">{article.title || titleFromUrl(article.url)}</span>
          <span className="article-source">
            {article.site && <span className="article-site">{article.site}</span>}
            <time dateTime={new Date(article.readAt * 1000).toISOString()}>
              {formatTime(article.readAt)}
            </time>
            {minutes && <span className="article-minutes">{minutes} min read</span>}
            <RotBadge item={article} />
          </span>
          {article.excerpt && <span className="article-excerpt">{article.excerpt}</span>}
        </span>
      </a>
      {article.note && <p className="article-note">{article.note}</p>}
      <Mentions mentions={mentions} />
    </li>
  )
}

// A site's favicon (via Google's service), falling back to a 🔗 glyph when the
// url won't parse or the image can't load — so a link always has an icon, the
// way the timeline always gives concerts and activities one.
export function Favicon({
  url,
  className,
  fallback = '🔗',
}: {
  url: string
  className?: string
  fallback?: string
}) {
  const [failed, setFailed] = useState(false)
  const src = failed ? null : faviconUrl(url)

  if (!src) {
    return (
      <span className={[className, 'is-emoji'].filter(Boolean).join(' ')} aria-hidden="true">
        {fallback}
      </span>
    )
  }
  return (
    <img
      className={className}
      src={src}
      alt=""
      width={16}
      height={16}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  )
}

// A saved link — deliberately lighter than ArticleCard: one quiet line of
// favicon + title + host, with the note as a plain muted line under it. No card
// image, no timestamp; /links is a list of pointers, not a reading log.
export function LinkRow({ link, mentions }: { link: Link; mentions?: Mention[] }) {
  const realTitle = link.title?.trim()
  const title = realTitle || titleFromUrl(link.url)

  let host = link.site
  if (!host) {
    try {
      host = new URL(link.url).hostname.replace(/^www\./, '')
    } catch {
      host = null
    }
  }
  // Only show the host next to a real title — titleFromUrl already ends in the host.
  const showHost = Boolean(realTitle) && host && host.toLowerCase() !== title.toLowerCase()

  return (
    <li className="link-row">
      <a className="link-row-link" href={savedHref(link)} target="_blank" rel="noopener noreferrer">
        <Favicon url={link.url} className="link-row-favicon" />
        <span className="link-row-text">
          <span className="link-row-title">{title}</span>
          {showHost && <span className="link-row-host">{host}</span>}
          <RotBadge item={link} />
        </span>
      </a>
      {link.note && <p className="link-row-note">{link.note}</p>}
      <Mentions mentions={mentions} />
    </li>
  )
}
