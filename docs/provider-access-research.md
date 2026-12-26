# Making Toonily and MangaGG available again

Researched 2026-12-26.

## Update, 2026-12-26: opt-in page solvers added

At the project owner's request, an experimental page-solver plug-in was added, at first off by default and since made the default, with Toonily enabled in the app (see [`solver-plugins.md`](solver-plugins.md)). This reverses "This project will not build them" below; the findings and risks there still apply, including that the site owners have not given permission.

| Live result | FlareSolverr (patched) | EzSolver |
|---|---|---|
| Toonily | Search, chapters, pages, images and PDF download work | Search works; series page check does not clear |
| MangaGG | Search, chapters, page list and covers work | Same |

MangaGG's chapter images fail for every client, including a normal Chrome: its image servers return HTTP 521 (checked 2026-12-26). Challenge cookies from a solver do not work from Node, so solved pages and images come back from the solver itself.

## Summary

- Both sites put a Cloudflare bot check in front of the requests ManVerse makes, so the app never receives a page.
- There is **no route that restores them inside the ManVerse reader** without the site owners' permission.
- Users can still reach both sites through their own browser, or possibly through a site window inside the desktop app (untested).
- Recommended: ship the MangaFire fix, add "Open on site" for the two blocked providers, and help users move their library to a working source.

## What was tested

| Request | Toonily | MangaGG |
|---|---|---|
| Node `fetch`, `https`, `http2` (the app's main path) | Challenged (403) | Challenged (403) |
| Headless Chrome (the app's fallback) | Challenged | Challenged |
| RSS feed and sitemap, honest app user agent | Challenged | Challenged |

`mangagg.me`, listed as an alternate host in `packages/core/src/providers.ts`, no longer resolves.

Not tested: a normal visible browser used by a person, the Tauri webview, and whether the existing Toonily and MangaGG parsers still match the current pages.

## Ideas that are ruled out

Disguising headless or background Chrome, imitating a browser's network fingerprint, challenge-solving tools and services, and a CLI wrapping any of these. All of them exist to get automated traffic past a check that is there to stop it. This project will not build them.

A background Puppeteer Chrome is also not a supported way to pass a challenge. Cloudflare states that ["automated browsers are not supported for solving production challenges"](https://developers.cloudflare.com/cloudflare-challenges/reference/supported-browsers/). Moving the code into a CLI does not change what the site sees.

## Routes that remain

| Route | What users get | Effort | Main risk |
|---|---|---|---|
| A. Open in their browser | Read on the site, track in ManVerse | Small | Leaves the app |
| B. Site window in the desktop app | Read on the site, inside ManVerse | Medium | Cloudflare may reject the webview |
| C. Owner permission | Full ManVerse reader and downloads | Unknown | No reply, or refusal |
| D. Move library to a working source | Full reader, on another source | Medium | Not every title exists elsewhere |
| E. Add MangaDex | Full reader, on another source | Medium | Many licensed titles are missing |

### A. Open in the user's browser

The desktop app already loads `tauri-plugin-opener`; web and self-hosted clients need only a normal link. Saved series open at their stored URL. Search links to the site's own results page:

- `https://toonily.com/search/<term>`
- `https://mangagg.com/?s=<term>&post_type=wp-manga`

Users update reading progress themselves.

### B. Site window inside the desktop app

A second Tauri window that loads the site. A person browses it and passes any check themselves. ManVerse does not script the page or read its content.

- **Security:** by default, Tauri's API is [only accessible to code bundled with the app](https://v2.tauri.app/security/capabilities/). Give the window its own label, keep it out of `src-tauri/capabilities/default.json` (currently limited to `main`), and never add a `remote` grant for these sites.
- **Unknown:** Cloudflare lists webviews and embedded browsers under [limited support](https://developers.cloudflare.com/cloudflare-challenges/reference/supported-browsers/). Prototype this on Windows, macOS and Linux before promising it.
- **Limits:** desktop only, with the site's own layout and ads. No ManVerse reader or downloads.
- **Optional:** update progress from the window's address when the user opens a chapter.

### C. Permission from the site owners

The owner can add a Cloudflare rule that lets ManVerse through. Registering as a [verified bot](https://developers.cloudflare.com/bots/concepts/bot/verified-bots/) does not replace this, because the owner still decides what to allow.

A desktop app complicates it: any secret shipped in the app can be extracted. The practical version routes these two providers through a server you run, which the owner allows. That adds running cost, and makes you the one redistributing their pages, so check the legal position first.

Draft request:

> Subject: Reader app access for ManVerse
>
> Hello, I maintain ManVerse, an open-source manga reader. Your Cloudflare check now blocks it, and some of my users read on your site. Would you allow it, through a feed, an API or a rule for a server I run? I can agree on rate limits, keep your name and links visible, and remove the integration whenever you ask. If the answer is no, I will leave it unsupported.

### D. Move library entries to a working source

For each saved Toonily or MangaGG series, search MangaFire and AsuraScans by title, let the user confirm the match, and carry over the chapter number. The API already has a mapping route (`POST /api/manga/{id}/map`).

The current MangaFire search uses the site's default content filter, which hides mature ratings, so some Toonily titles may not appear until that is made a setting.

### E. Add MangaDex

A documented public API, and no bot check on a test request. Its [usage policy and limits](https://api.mangadex.org/docs/) require:

- credit to MangaDex, and to scanlation groups, honouring their removal requests;
- no ads or paid services (donations are allowed);
- about [5 requests per second per IP](https://api.mangadex.org/docs/2-limitations/), with an honest `User-Agent`;
- images proxied through your own server, which ManVerse already does.

It is a new source, not a replacement: its catalogue differs from Toonily's and MangaGG's.

## Recommended order

1. Release the MangaFire fix.
2. Label Toonily and MangaGG as unavailable and add route A.
3. Build route D.
4. Send the request in route C.
5. Prototype route B if users still want these two sites inside the app.
