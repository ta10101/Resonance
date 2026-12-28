# Resonance

Resonance is a local-first Holochain hApp prototype for locally synthesized sleep soundscapes and peer-shared frequency recipes. It makes no medical or curing claims.

## Screenshots

![The frequency player with four presets, level, binaural offset and sleep timer](docs/screenshots/player.jpg)

<details>
<summary>Recipes saved on the device (example data)</summary>

![Two example recipes saved as local drafts](docs/screenshots/recipes.jpg)

</details>

## Architecture

- `backend/zomes/frequency_integrity` defines and validates the small `FrequencyRecipe` entries. The DHT contains recipe metadata and Holochain relationship links only; audio bytes are never part of a zome payload.
- `backend/zomes/frequency_coordinator` exposes `create_recipe`, `get_recipe`, `list_recipes`, and `remix_recipe`. Recipes are indexed by a deterministic Holochain path anchor.
- `web/audio/audio-engine.js` synthesizes tones locally, schedules gain ramps, supports binaural carriers and sleep fades, and processes local BYO audio without uploading or persisting it. Track mode can add a quiet exact-Hz tone without changing the music, or use SoundTouch AudioWorklet to shift pitch while preserving duration.
- `web/` is a responsive, dependency-light player. The Holochain client is loaded only when connecting to an already installed/enabled hApp.

The pitch-shift mode treats the selected frequency as the target A4 reference, starting from A4=440 Hz. It changes the music's pitch/key and may sound substantially different at larger shifts; the tempo is held constant. The tone-overlay mode leaves the music unchanged and adds the selected sine tone only while the track plays. Frequency descriptions report popular wellness associations with an explicit note that healing and brainwave-entrainment effects are not established.

## Versions and references

The backend pins HDK `0.7.2` and the matching HDI `0.8.2`. The Nix flake follows the official Holonix `main-0.7` template, and `flake.lock` pins the development environment.

The JavaScript app pins `@holochain/client` `0.21.2`, from the client project's 0.21 line documented as compatible with Holochain 0.7.x.

- [Holochain releases](https://github.com/holochain/holochain/releases)
- [Holochain developer setup](https://developer.holochain.org/get-started/)
- [Holonix 0.7 template](https://github.com/holochain/holonix/tree/main-0.7)
- [Holochain JavaScript client](https://github.com/holochain/holochain-client-js)

## Development

The public app source does not include local Holochain profiles, desktop wrapper profiles, personal memory, logs, private audio, or generated packages.

### Clean WSL2 setup

Prerequisites: WSL2 Ubuntu, Nix with flakes enabled, Node.js, and npm. From a fresh checkout:

```sh
cd ~/resonance
nix --extra-experimental-features "nix-command flakes" develop
```

In the Nix shell, verify and build the web player:

```sh
cd ~/resonance/web
npm ci
npm test
npm run build
npm audit --audit-level=low
npm run dev
```

Run Holochain checks and package the app:

```sh
cargo test --manifest-path backend/Cargo.toml --workspace
cargo check --manifest-path backend/Cargo.toml --workspace --target wasm32-unknown-unknown
cargo build --manifest-path backend/Cargo.toml --workspace --release --target wasm32-unknown-unknown
hc app pack --recursive backend/workdir --output backend/workdir/resonance.happ
```

The connection panel expects an existing app interface for an installed hApp with role `resonance` and zome `frequency_coordinator`. The app WebSocket token is held in memory only. Without a conductor connection, recipes can be saved as small local drafts.

## Desktop packaging and privacy

The UI recognizes Kangaroo Electron's injected app-interface settings and connects to its bundled conductor automatically. To create the `.webhapp` that Kangaroo installs, enter the Nix development shell and run:

```sh
nix --extra-experimental-features "nix-command flakes" develop
npm --prefix web run package:webhapp
```

The command builds the UI archive and packages it with `backend/workdir/resonance.happ` as `backend/workdir/resonance.webhapp`. The archive and conductor bundles are generated artifacts and are excluded from Git.

The experimental Kangaroo Electron checkout is separate at `~/resonance-desktop`. On Windows 11 with WSLg, run it from WSL using:

```sh
cd ~/resonance
nix --extra-experimental-features "nix-command flakes" develop --command bash -lc "cd ~/resonance-desktop && corepack yarn dev"
```

This opens a Linux desktop window through WSLg; it is not a native Windows installer. Its current bootstrap and relay URLs deliberately point to localhost, so recipes remain local and cannot sync with peers. Kangaroo Electron's Holochain 0.7 support is marked unstable and does not have a stable release suitable for a public installer.

The wrapper writes rotating logs to the local profile and offers manual export; there is no automatic log upload in that code path, but review diagnostics before sharing them. Its optional-password mode permits a generated fallback `.pw` file beside profile data when skipped; this is convenience, not strong protection against local account access. The wrapper was hardened to avoid logging profile paths, set restrictive POSIX permissions on that fallback file, restrict its custom UI protocol to files within the packaged UI, and disable production DevTools. Do not publish a desktop build until production bootstrap/relay endpoints and the runtime's key/password policy are selected and tested.

Selected audio is loaded as a browser-local file object, never added to a recipe or sent to the DHT. “Remove track from player” releases the app's reference and revokes its object URL; the original file on disk is unchanged, and software cannot promise immediate erasure of browser memory. Local recipe drafts are stored in browser `localStorage`; “Clear local drafts” removes those drafts only, not recipes already shared through the DHT.

Generated `node_modules/`, `dist/`, Rust targets, `.happ`/`.webhapp` bundles, ZIPs, logs, environment files, personal memory, and local private media are excluded by `.gitignore`. A public source repository should contain only source, manifests, lockfiles, documentation, configuration templates, and intentionally public assets. Scan all staged files again after initializing or cloning a repository and before publishing.

## Recipe validation

The integrity zome restricts segment frequencies to `20–20,000 Hz`, binaural offsets to a finite magnitude of at most `100 Hz`, segments to `1–64`, individual durations to at most one day, fade values to finite non-negative values no longer than their segment, and gains to `−60–0 dB`. The four player presets are `432`, `528`, `639`, and `741 Hz`.
