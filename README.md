# electron

A minimal Electron application with TypeScript

## Recommended IDE Setup

- [VSCode](https://code.visualstudio.com/) + [ESLint](https://marketplace.visualstudio.com/items?itemName=dbaeumer.vscode-eslint) + [Prettier](https://marketplace.visualstudio.com/items?itemName=esbenp.prettier-vscode)

## Project Setup

### Install

```bash
$ npm install
```

### Development

```bash
$ npm run dev
```

### Local API Keys

SteamGridDB artwork lookup runs in the Electron main process so API keys are not exposed to
the renderer. For development, set `STEAMGRIDDB_API_KEY` before starting the app. For a persistent
local key, put the raw key in:

```text
%APPDATA%\nexus\secrets\steamgriddb-api-key.txt
```

### Build

```bash
# For windows
$ npm run build:win

# For macOS
$ npm run build:mac

# For Linux
$ npm run build:linux
```
