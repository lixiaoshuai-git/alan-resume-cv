# alan-resume-cv

[![Deploy to Cloudflare Pages](https://github.com/lixiaoshuai-git/alan-resume-cv/actions/workflows/deploy.yml/badge.svg)](https://github.com/lixiaoshuai-git/alan-resume-cv/actions/workflows/deploy.yml)

Personal resume — static HTML, zero dependencies, deployed on **Cloudflare Pages**.

## Live
- https://alan-resume-cv.pages.dev

## Stack
- Vanilla HTML / CSS (single file, print-friendly A4 layout)
- GitHub Actions + Wrangler CI/CD → Cloudflare Pages (`site/` → `main`)

## Local preview
```bash
python3 -m http.server 8000 -d site
```

## Update
Edit `site/index.html` and push to `main` — GitHub Actions deploys automatically.
You can also trigger a manual deploy from **Actions → Deploy to Cloudflare Pages → Run workflow**.
