# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

The desktop app is a Tauri window around this same web interface (the operating system's own web engine). Phones and other computers open it in a browser.

## Users

**Primary:** people who follow many ongoing manga and manhwa series, usually on their own computer. They come back often to pick up where they left off, see what is new, and keep AniList in step.

**Also served:** people who host ManVerse at home (from the desktop app or with Docker) and read from a phone, tablet or second computer.

## Product Purpose

ManVerse finds a series across several sources, reads it in one place, and keeps history, downloads and tracking together. It runs on the reader's own machine, with no hosted service behind it.

It succeeds when a returning reader can resume the right chapter of the right series without having to remember where they were or which site they were on.

## Positioning

One home for everything: finding, reading, history, downloads and AniList progress in a single place, instead of spread across reading sites and a separate tracker.

## Operating Context

- **Returning:** Home and History lead back to the last chapter read. History covers local reading and AniList activity.
- **Finding:** AniList supplies series information, search and rankings. "Find on Providers" looks for a readable copy on the sources, which often use different titles for one series.
- **Reading:** long vertical webtoon chapters, for long sessions. Chapters can be downloaded as PDFs for offline reading.
- **Tracking:** the account page opens on Overview, with a reading map and statistics split between AniList and local reading.
- **Setup:** connecting AniList means creating a personal AniList API client and pasting its ID and secret, because ManVerse has no shared one. An AniList client allows only one redirect address at a time, so local and home-network use need different ones.
- **In the background:** the desktop app has a system tray icon and notifications.

## Capabilities and Constraints

- **Sources:** Asura Scans, Toonily, MangaGG and MangaFire. They are third-party sites that can be slow, blocked or missing a series, so every outcome needs a clear state, including "nothing found".
- **Desktop systems:** Windows, macOS and Linux. The Linux window uses WebKitGTK, which behaves differently from Chrome; check visual and motion work there.
- **Must work without AniList:** reading, library and history stay fully usable with no account connected. Without one, the library belongs to the device: each browser or desktop window has its own. Adding it to an AniList account later happens only when the reader asks.
- **Must stay complete on phones and in browsers:** they get the same features as the desktop window, except controls that only make sense there, such as window buttons and the tray.
- **Existing features stay.** Restyling never drops, buries or reorders one without asking.
- **Terms:** "provider" is a source site; "series" is a title; "Library" is the reader's list; "History" is what they have read.
- **Engineering rules:** `../AGENTS.md` is binding for all code changes.

**Undecided**
- Whether every current colour theme stays. The owner did not list this as a requirement. Any theme that ships must be readable.
- Whether the "Official AniList Integration" label on the sign-in page is accurate. Nothing in the repository shows an endorsement by AniList; do not repeat the claim elsewhere.

## Brand Commitments

- Name: **ManVerse**, written with a capital V.
- Logo: `public/logo.png`.

## Evidence on Hand

- Real series information, covers and rankings from AniList, and chapters from the four sources.
- Open source under Apache-2.0, with releases on GitHub. The current version is 2.0.3.
- There are no testimonials, user counts, press quotes or benchmarks against other readers. Do not invent any.

## Product Principles

1. **Resuming comes first.** The next chapter is always close at hand.
2. **One home.** A reader should not need to leave ManVerse to find, read or track a series.
3. **AniList adds, it never gates.** Connecting an account brings more; its absence takes nothing away.
4. **No dead ends.** Every error, empty result and failed sign-in offers a way forward inside the app.
5. **Comfort over density.** When they conflict, comfortable reading wins over showing more.

## Accessibility & Inclusion

Required standard: **WCAG 2.2 AA**, in every theme. That includes text contrast, full keyboard use, visible focus and reduced motion.

An automated test (`lib/theme-contrast.test.ts`) already checks text contrast in each theme. The app as a whole has not been audited against the standard.
