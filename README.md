# alan-resume-cv

[![Deploy to Cloudflare Pages](https://github.com/lixiaoshuai-git/alan-resume-cv/actions/workflows/deploy.yml/badge.svg)](https://github.com/lixiaoshuai-git/alan-resume-cv/actions/workflows/deploy.yml)

Bilingual (中文 / English) personal resume with password-protected online editor — hosted on **Cloudflare Pages + D1**, code CI/CD via **GitHub Actions + Wrangler**.

## Live
- https://alan-resume-cv.pages.dev

## Architecture (SSOT)

- **Content source of truth**: Cloudflare D1 (`alan-resume-data`) — single-row JSON state in `resume_state` + rolling history (last 50 versions) in `resume_history`.
- **Code / template**: this GitHub repository (`site/`). Pushing code never overwrites content in D1.
- **Backend**: Pages Function at `functions/api/resume.js`
  - `GET /api/resume` — public read (falls back to static `site/data/resume.json` only if D1 row is missing).
  - `POST /api/resume?action=verify` — verify edit password.
  - `POST /api/resume` (default / `?action=save`) — save with optimistic lock (`baseVersion`); returns `409` on concurrent edits (`force: true` to override). Writes `resume_state` + `resume_history` in one atomic D1 batch and prunes history to 50 versions.
  - `POST /api/resume?action=history` / `?action=history-get` — list / fetch historical versions.
- **Secrets**: `EDIT_PASSWORD` is stored as a Cloudflare Pages encrypted secret (`secret_text`), never committed to GitHub. Passwords are only kept in the browser's `sessionStorage`.

## CI/CD

Push to `main` → GitHub Actions runs `wrangler pages deploy site --project-name=alan-resume-cv --branch=main` from the repo root, deploying both static assets (`site/`) and Pages Functions (`functions/`).

## Local preview

Static fallback preview (API will gracefully fall back to embedded snapshot):
```bash
python3 -m http.server 8000 -d site
```

Full local dev with local D1:
```bash
echo 'EDIT_PASSWORD=<local-test-password>' > .dev.vars   # gitignored
npx wrangler pages dev site --d1 DB=local-test --persist-to /tmp/wrangler-local
```
