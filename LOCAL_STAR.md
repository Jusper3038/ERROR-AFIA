# Local Star Runbook

Use this file when another model, developer, or deployment agent needs to run this project locally or prepare it for Vercel.

## Project Type

- React + TypeScript + Vite app
- Local dev port: `4173`
- Node requirement from `package.json`: `22.x`
- Main local env file: `.env.local`
- Existing build output folder: `dist/`

## Fast Normal Local Run

From the project root:

```powershell
npm run setup
npm run dev
```

Open:

```text
http://127.0.0.1:4173/
```

`npm run setup` is preferred over raw `npm install` because this machine previously had `NPM_CONFIG_OFFLINE=true`, which caused broken partial installs.

## If Npm Fails With Offline Cache Errors

Common error:

```text
cache mode is 'only-if-cached' but no cached response is available
```

Cause:

```text
NPM_CONFIG_OFFLINE=true
```

Bypass:

```powershell
$env:NPM_CONFIG_OFFLINE='false'
npm run setup
```

The repo also includes `.npmrc` and `scripts/setup.mjs` to force npm online during setup.

## If Vite Is Not Recognized

Common error:

```text
'vite' is not recognized as an internal or external command
```

Cause:

`node_modules` is missing or only partially installed.

Fix:

```powershell
npm run setup
npm run dev
```

If a damaged `node_modules` folder is blocking install, rename it instead of waiting for a slow Windows recursive delete:

```powershell
Rename-Item node_modules node_modules.partial
npm run setup
```

## Quick Local Bypass Without Installing Dependencies

If `dist/` exists and the goal is only to preview the app:

```powershell
npm run serve:dist
```

Open:

```text
http://127.0.0.1:4173/
```

This uses `local-static-server.mjs`, which depends only on Node built-in modules. It does not provide hot reload and does not rebuild the app.

## If Port 4173 Is Already In Use

Find the process:

```powershell
netstat -ano | Select-String ':4173'
```

Stop it by process id:

```powershell
Stop-Process -Id <PID> -Force
```

Then start again:

```powershell
npm run dev
```

## Required Environment Variables

Local development expects `.env.local` with:

```text
VITE_SUPABASE_PROJECT_ID=
VITE_SUPABASE_PUBLISHABLE_KEY=
VITE_SUPABASE_URL=
GEMINI_API_KEY=
VITE_GEMINI_MODEL=
```

Browser-exposed variables must start with `VITE_`.

## Vercel Deployment Notes

Use these Vercel settings:

```text
Framework Preset: Vite
Install Command: npm run setup
Build Command: npm run build
Output Directory: dist
```

Add the same required environment variables in Vercel Project Settings.

Important:

- `VITE_SUPABASE_URL`, `VITE_SUPABASE_PROJECT_ID`, and `VITE_SUPABASE_PUBLISHABLE_KEY` are client-side values.
- `GEMINI_API_KEY` should stay server-side when used by API routes.
- Do not use localhost URLs in Vercel production variables.
- If using Ollama in production, set a public `OLLAMA_BASE_URL`, not `localhost`.

## Vercel Build Troubleshooting

If Vercel install fails with npm offline or cache behavior, set:

```text
NPM_CONFIG_OFFLINE=false
```

If Vercel uses the wrong Node version, ensure `package.json` keeps:

```json
"engines": {
  "node": "22.x"
}
```

If routing refreshes return 404, keep `vercel.json` in place. It should rewrite app routes back to `index.html`.

## Known Good Commands

```powershell
npm run setup
npm run dev
npm run build
npm run serve:dist
```

## Current Fixes In This Repo

- `.npmrc` forces online registry behavior.
- `scripts/setup.mjs` overrides `NPM_CONFIG_OFFLINE=true`.
- `local-static-server.mjs` serves `dist/` without installing dependencies.
- `package.json` has `setup`, `dev`, `start`, and `serve:dist` scripts.
