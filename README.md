# Weft

A standalone local memory experiment for existing agent harnesses, starting with Pi. This repository currently contains only a minimal TypeScript development scaffold.

There is no capture extension, HTTP service, memory worker, database connection, or retrieval implementation yet. `src/index.ts` is only a placeholder.

## Setup and checks

Requires Node.js 24 or newer and npm. `.nvmrc` pins the development version; if you use nvm, run `nvm install` and `nvm use` first.

```sh
cd /home/i2phi/Documents/dev/weft
npm ci --ignore-scripts
npm run check
npm run build
```

`check` runs TypeScript checking. `build` emits JavaScript into `dist/`. There are no behavioral tests yet.

## Working here

Read [AGENTS.md](AGENTS.md) before making changes. This repository is independent of BrandCy; no BrandCy code, credentials, or data have been copied into it.
