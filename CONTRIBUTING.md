# Contributing

Issues and pull requests are welcome, in English or Chinese. What you contribute is published under the [MIT license](LICENSE) of the project.

## Setup

Node 22 (22.20 or newer), 24 (24.7 or newer) or 26, and npm. Google Chrome for the end-to-end tests.

```sh
npm ci
npm run dev        # builds, watches, serves with the demo site and private-network crawling enabled
npm run check      # typecheck, lint, unit tests
npm run build && npm run test:e2e
```

The end-to-end tests also run in other engines: `npx playwright-core install firefox webkit`, then `POPBELL_BROWSER=firefox npm run test:e2e` (or `webkit`).

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the parts fit together.

## Before you open a pull request

- `npm run check` passes.
- Behaviour changes come with a test, including hostile input where input is involved.
- No new runtime dependency or native module without discussing it in an issue first.
- Types shared between server, widget and admin live in `src/shared/api.ts`; server seams in `src/server/contracts.ts`.
- Database changes are appended to `MIGRATIONS` in `src/server/db/schema.ts`; never edit a released migration.
- Text and looks follow [docs/STYLE.md](docs/STYLE.md).
- Never call a real or paid model from tests; use `scripts/mock-llm.mjs`.
- The pictures in `website/images/` belong to the README, the user guide and the website. After a change to the looks, take them again with `scripts/pictures.mjs` and `scripts/clip.mjs`.

## Languages

- Code, comments, commit messages and guides are in English.
- Five guides also have a Chinese version next to them that ends in `.zh.md`: [README](README.zh.md), [GUIDE](docs/GUIDE.zh.md), [DEPLOY](docs/DEPLOY.zh.md), [INTEGRATE](docs/INTEGRATE.zh.md) and the [README of the mini program component](integrations/wechat-miniprogram/README.zh.md). Keep both in step: the same sections, the same facts, each in its own natural wording. If you do not write Chinese, say so in the pull request.
- All texts of the console and the widget need both languages, in `src/admin/i18n/` and `src/widget/i18n.ts`. The mini program component has its own in `integrations/wechat-miniprogram/popbell/lib/words.js`, and `start.sh` prints every message in both as well.
