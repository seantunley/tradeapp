# App Builder

Describe a web app in plain English. Claude builds it, you see it running in a live preview, then you keep chatting to change it. Projects, chat history and every version are stored in Postgres.

Stack: Next.js 16, React 19, TypeScript, Tailwind v4, Prisma + Postgres (Neon), Claude Opus 5.5 via the Anthropic SDK.

## Setup

```bash
npm install
cp .env.example .env   # fill in ANTHROPIC_API_KEY and the two Postgres URLs (Next and Prisma both read .env)
npm run db:deploy      # creates the tables
npm run dev
```

Open http://localhost:3000.

## How it works

- `src/app/page.tsx`: start a new app from a prompt and list your existing apps.
- `src/app/p/[id]/Builder.tsx`: chat on the left, live preview on the right, a version picker, open in a new tab, and download.
- `src/app/api/projects/[id]/chat/route.ts`: streams Claude's reply and saves it when it finishes, even if you close the tab mid-build. Only the latest version's code is sent back to the model, so long chats stay cheap.
- `prisma/schema.prisma`: `Project` and `Message`. An assistant message with `html` is one version.

## Scripts

`npm run dev` · `npm run build` · `npm run typecheck` · `npm run lint` · `npm test` · `npm run db:migrate` (new migration) · `npm run db:deploy` (apply migrations)

## Not built yet

- User accounts. There is no login, so don't deploy it publicly: anyone with the URL could spend your API credit. When accounts are added, previews must move to a separate domain.
- Generated apps are single HTML files (frontend only). Full-stack generated apps, one-click deploy and GitHub export are next.
