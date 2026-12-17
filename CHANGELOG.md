# Changelog

All notable changes to `@mano8/astro-auth-m8` are documented here.

This project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
The major version tracks the supported `fa-auth-m8` **API contract**, not just
this package's own surface: a backend contract repoint is always a major.

## [Unreleased]

### Security

- **`css-what` `7.0.0` → `8.1.0`** through an npm `overrides` entry
  (`"css-what": "^8.1.0"`). It closes
  [GHSA-4x64-245j-54h4](https://github.com/advisories/GHSA-4x64-245j-54h4),
  [GHSA-2xp8-p559-r942](https://github.com/advisories/GHSA-2xp8-p559-r942) and
  [GHSA-9j36-46c5-8qff](https://github.com/advisories/GHSA-9j36-46c5-8qff)
  (moderate: raw CSS delimiters re-emitted in selectors, and deeply nested
  selectors exhausting the call stack), which reached the tree through
  `astro` → `svgo` → `css-select`. `svgo` `4.1.0`, its latest release, still
  asks for `^7.0.0`, so only an override reaches the fix. `8.x` exports the
  same `parse`, `stringify`, `isTraversal` and types as `7.0.0`'s ESM build
  and drops only the CommonJS build, which `svgo` and `css-select` never load.
  `npm audit` now reports no vulnerability. The override shapes this
  repository's own installs only: npm ignores a dependency's `overrides`, so
  a host is unaffected, and nothing published changes.

## 2.8.0

Tracks `fa-auth-m8` `2.5.2` and raises the supported floor to `2.4.0`. A
minor: it adds provider-neutral OAuth (`C4`) and email re-authentication,
and narrows the supported service range to `>=2.4.0 <3.0.0` (`D-m`). The
`fa-auth-m8@2.0` contract and the `3.0.0` ceiling stay, and no peer range
changes. It also serializes identity transitions and isolates each user's
data (`U0`), and makes `logout()` end the session at the server (#50).

### Supported backend

- **Tested service version `2.4.0` → `2.5.2`; minimum `2.0.0` → `2.4.0`**
  (`FA_AUTH_M8_TESTED_SERVICE_VERSION`, `FA_AUTH_M8_MIN_SERVICE_VERSION`,
  `package.json` `faAuthM8`, README, `REPOSITORY_CONTEXT.md`). `fa-auth-m8`
  `2.5.2` keeps `CONTRACT_VERSION` `2.0` and `CONTRACT_RANGE`
  `>=2.0.0 <3.0.0`. It was published and read back from Docker Hub
  (tag `v2.5.2` = `main` `52001d0`, index `sha256:ac2f5a2b…`, amd64 and
  arm64, in-image `__version__` `2.5.2`). A backend below `2.4.0` still
  answers, but the browser preflight now warns that it is out of range, and
  `assertFaAuthM8Compatibility` throws. From `2.4.0` an email change needs
  `current_password`, which this release sends; the provider-neutral OAuth
  calls need `2.5.0`, and `enabledOAuthProviders(meta)` returns `[]` below
  it.

### Added

- **Provider-neutral OAuth (`C4`, for `fa-auth-m8` `2.5.0`).**
  `getOAuthLoginUrl(provider, params)` (`GET /oauth/{provider}/login-url/`),
  `exchangeOAuthCode(body)` (`POST /oauth/exchange/`) and
  `useOAuthLogin(provider, redirectUri)`; `OAuthLoginUrlResponseSchema` and
  `OAuthExchangeResponseSchema` (its `name`/`avatar` reuse
  `emptyStringAsNull`). A malformed provider id is refused before any
  request. `enabledOAuthProviders(meta)` reads the enabled provider ids from
  `GET /meta` (`[]` before `2.5.0`); `ServiceMetaSchema` gains an optional
  `oauth_providers`. These need `fa-auth-m8` `2.5.0`.
- `ProviderIdSchema`, `PROVIDER_ID_PATTERN` and `BUILTIN_AUTH_PROVIDERS`.
- **Email re-authentication (`U0`, for `fa-auth-m8` `2.4.0`).**
  `UserUpdateMeSchema` accepts an optional `current_password`, so the
  headless `updateProfile` can change the email of a password account again.
  The server's refusals reject with an `EmailChangeError` (a subclass of
  `ApiError`) whose `reason` is `current_password_required`,
  `incorrect_password` or `not_allowed` (an OAuth account). A successful
  change revokes every session, this one included. Older backends ignore
  the field.

### Changed

- **Provider ids are an open set.** `AuthProviderTypeSchema` accepts any
  well-formed id (`^[a-z][a-z0-9_-]{1,31}$`, auth-sdk-m8's pattern) instead
  of only `password` and `google`, so a user of a provider added to the
  backend later still parses. `AuthProviderType` is
  `"password" | "google" | (string & {})`: code that switches exhaustively
  over the two names needs a default branch. `UserCreateSchema` and
  `UserUpdateSchema` treat every provider other than `password` as an OAuth
  provider.
- `GoogleLoginUrlResponseSchema` and `GoogleExchangeResponseSchema` are the
  provider-neutral schemas; `getGoogleLoginUrl`, `exchangeGoogleCode` and
  `useGoogleLogin` keep the `/google-api/` paths, which every supported
  backend serves (deprecated aliases from `2.5.0`, where the exchange alias
  accepts any provider's code).
- **Identity transitions are serialized (`U0`).** A login, an OAuth
  exchange, a logout, a refused refresh and another tab's sign-in each start
  a new identity epoch. A request of the previous identity is aborted and
  rejects with a `DOMException` named `AbortError`; its answer is never
  applied, cleared on, refreshed for or retried as the new user (it used to
  be). Refresh, login, OAuth exchange and logout run one at a time, under
  the Web Locks API across tabs where the browser has it, and share one
  refresh. A login first ends the session this context holds. Transitions
  are announced to the other tabs (`BroadcastChannel`, or a `storage`
  event) with a random id only. Without Web Locks, a refresh that returns
  another user is never adopted: both sessions are ended and the context
  signs out. The OAuth exchanges now also hold the access token they
  return.
- **The query cache follows the user (`U0`).** `AuthProvider` cancels and
  removes every `auth` query on each transition, and the hooks key private
  data by the user id, so user B never sees user A's sessions, API keys,
  dashboard or admin data.
- **The starter OAuth callback reads the fragment (`U0`).** `CallbackView`
  reads `#auth_code` and `#auth_error` (what every `fa-auth-m8` version
  sends), shows one generic message on a refusal, and removes the code from
  the address bar before any request. The `?code=` and `?auth_code=` query
  forms are **deprecated**, still read, and will be removed only in a
  release that announces it. Before this, the starter callback could not
  complete a Google sign-in against any backend.

### Fixed

- **Google sign-in of an account without an avatar (`S1FA`, `N131`).**
  `fa-auth-m8` up to `2.4.0` sends `"avatar": ""` (and `"name": ""`) in the
  exchange for an account without them, and the exchange schema refused the
  empty avatar as an invalid URL: every first Google sign-in failed in the
  host. The exported `emptyStringAsNull(schema)` reads an empty or
  whitespace-only string as `null`; the exchange schemas use it for `name`
  and `avatar` (now bounded at 255 characters, like the user schemas). A
  non-empty avatar that is not a URL is still refused.
- **`logout()` ends the session at the server (#50).** On a page that had
  just loaded, no access token was in memory yet: the logout went out
  without a bearer, `fa-auth-m8` answered `401`, and the session stayed
  live while the browser looked signed out. `logout()` now refreshes first
  when it holds no token or its token has expired, and sends the logout
  with the fresh one. When the service has no session either, it clears the
  local state and rejects with an `UnauthenticatedError`; the starter
  logout page then navigates to the login page.

## 2.7.5

Tracks `fa-auth-m8` `2.4.0`, the account-security release. A patch: the
supported backend contract stays `fa-auth-m8@2.0` (range `>=2.0.0 <3.0.0`),
and no peer range changes. It is published so that the sibling plugins and
`fa-ui-m8` can floor a plugin that tracks `2.4.0`; the release that adds
`current_password` to the headless email change and raises the floor to
`2.4.0` follows.

### Changed

- **Tested service version `2.3.0` → `2.4.0`**
  (`FA_AUTH_M8_TESTED_SERVICE_VERSION`, `package.json`
  `testedServiceVersion`, README, `REPOSITORY_CONTEXT.md`). `fa-auth-m8`
  2.4.0 keeps `CONTRACT_VERSION` `2.0` and `CONTRACT_RANGE`
  `>=2.0.0 <3.0.0`, so the MIN, MAX and contract constants stay. 2.4.0 was
  published and read back from Docker Hub on 2026-12-07 (manifest
  `sha256:13f7f109…`, `__version__` `2.4.0`).

### Known limitation against `fa-auth-m8` 2.4.0

- **The headless email change is refused.** From `2.4.0`, `PATCH
  /profile/update/me/` needs `current_password` to change the email, and
  `UserUpdateMeSchema` here is `.strict()` without it. The server answers with
  a typed refusal and changes nothing (fail closed). Neither the starter UI
  nor `fa-ui-m8` changes the email (both show it read-only), so only a
  headless caller that changes the email is affected. The next release adds
  the field.
- A password change now revokes every session of the account, the caller's
  included. The plugin shows that as an expired session, and the user signs
  in again.
- Password login, refresh, logout and the Google code exchange
  (`POST /google-api/exchange/`, `credentials: "include"`) work unchanged.
  Since `2.4.0` the exchange response sets the `refresh_token` cookie
  (`HttpOnly`, `SameSite=Strict`), as the password login does.

### Fixed

- **The dependency compatibility gate runs `npm ls` without a shell.**
  Outside `npm run`, `scripts/verify-dependency-compat.mjs` spawned `npm`
  through a shell to find `npm.cmd` on Windows, which Codacy's Semgrep
  (`spawn-shell-true`) flags. It now runs the npm that is running it, or the
  npm bundled beside this Node, through `process.execPath`.
  `tests/dependency-compat.test.ts` covers that path by running the gate
  with `npm_execpath` removed. Neither file is in the published tarball, so
  no release is owed. Byte-identical across the fleet's npm repositories.

## 2.7.4

Tracks `fa-auth-m8` `2.3.0`. A patch: the supported backend contract stays
`fa-auth-m8@2.0` (range `>=2.0.0 <3.0.0`), and no peer range changes.

### Changed

- **Tested service version `2.2.5` → `2.3.0`**
  (`FA_AUTH_M8_TESTED_SERVICE_VERSION`, `package.json`
  `testedServiceVersion`, README). `fa-auth-m8` 2.3.0 moves to
  `auth-sdk-m8` 3.3.0 and lets a private-API consumer hold two secrets
  during a rotation; that is server configuration only, with no route or
  payload change. Its `CONTRACT_VERSION` stays `2.0` and its
  `CONTRACT_RANGE` `>=2.0.0 <3.0.0`, so the MIN, MAX and contract
  constants stay. 2.3.0 was published and read back from Docker Hub on
  2026-12-06 (`__version__` `2.3.0`).

## 2.7.3

Tracks `fa-auth-m8` `2.2.5` and `@mano8/astro-ui-m8` `1.5.4`, and clears the
dependency advisories. A patch: the supported backend contract stays
`fa-auth-m8@2.0` (range `>=2.0.0 <3.0.0`), and no peer range changes.

### Changed

- **Tested service version `2.2.3` → `2.2.5`**
  (`FA_AUTH_M8_TESTED_SERVICE_VERSION`, `package.json`
  `testedServiceVersion`, README). `fa-auth-m8` 2.2.4 and 2.2.5 change
  dependencies only (`auth-sdk-m8` 3.2.2 / 3.2.3, lock CVE fixes, `redis` 8);
  the `fa-auth-m8@2.0` contract and its `/meta` range are unchanged, so the
  MIN, MAX and contract constants stay. 2.2.5 was published and read back
  from Docker Hub on 2026-12-06 (`/meta` version `2.2.5`, contract `2.0`).
- **`@mano8/astro-ui-m8` dependency `^1.5.3` → `^1.5.4`**, the published
  release that clears its own advisories and moves to the Node 26 baseline
  (npm `latest` `1.5.4`, read back 2026-12-06). No block or export changes.

### Security

- **`npm audit` clean.** The lock carried 19 advisories (1 critical, 6 high),
  so `npm audit --audit-level=high` failed. `npm audit fix` (no `--force`)
  moves them inside the existing ranges, lock only: among others `astro`
  7.4.14, `vite` 8.4.1, `undici` 8.14.1, `source-map-js` 1.3.0, `vitest`
  4.1.12 with `@vitest/coverage-v8` 4.1.12 (the pair pin each other
  exactly), `zod` 4.6.7, `sharp` 0.35.6, `cross-spawn` 7.1.2. This includes
  and supersedes Dependabot #36, #37, #38 and #39.

### CI

- **Node 26.14.0 (Active LTS) is the baseline.** `astro` 7.4.6 and later
  (the advisory fix) require Node `>=22.23.4`, and the lock's `jsdom` 30 and
  `undici` 8 already declared engines above the old `22.13.0`. The Quality,
  Security and coverage jobs and the npm publish run on 26.14.0; the test
  matrix is `22.23.4` (Astro's floor), `24.x` and `26.14.0`, so consumers on
  older supported Node lines stay covered.
- **jsdom tests on Node 25+.** Node 25+ defines a global `localStorage` /
  `sessionStorage` whose getters return `undefined` without
  `--localstorage-file`, and vitest's jsdom environment does not replace
  names that already exist, so every `tests/react.test.tsx` case failed on
  Node 26 (on `main` too). `tests/setup/web-storage.ts` points both names at
  the jsdom window's storage in jsdom files only. The runtime already guards
  with `typeof localStorage === "undefined"`, so the package is unaffected.

## 2.7.2

Admits `@astrojs/react` 7 and Starlight 0.42 as peers, tracks the published
`@mano8/astro-ui-m8` `1.5.3`, and adds the fleet's dependency compatibility
gate. A patch: peer ranges only widen, with both old lines still accepted,
and the one floor that rises is to a published release. The supported
backend contract stays `fa-auth-m8@2.0` (range `>=2.0.0 <3.0.0`), and the
tested service version stays `2.2.3`.

### Changed

- **`@mano8/astro-ui-m8` floor `^1.5.2` → `^1.5.3`** in `dependencies`: the
  newest published release, read back as npm `latest`, with tag `v1.5.3` =
  `main` `6ec692b`. 1.5.3 is the release whose `lucide-react` peer accepts
  `^1.28.0` rather than exactly `1.28.0`, so a host on a newer `1.x` no
  longer breaks it. The lock moves that one entry; its `integrity` equals the
  registry's `dist.integrity`.
- **Peer `@astrojs/react` `^6.0.1` → `^6.0.1 || ^7.0.0`.** A host on
  `@astrojs/react` 7 (Dependabot's `fa-ui-m8` #40) failed this peer. The
  package imports nothing from `@astrojs/react`. 7.0.0 keeps the same React
  peer ranges and adds only an optional `oxc-transform-react` peer.
- **Peer `@astrojs/starlight` `^0.41.3` → `^0.41.3 || ^0.42.0`.** Starlight
  0.42 is the line built for `astro` 7.3. Under 0.41, `@astrojs/mdx` 7 pins
  `@astrojs/markdown-remark` 7.2.x, which is outside the `^7.3.0` optional
  peer that `astro` 7.3 declares. The 0.42 breaking changes (mobile-menu
  markup, the `tagline` option, `astro` ≥ 7.2.10) touch nothing this package
  overrides or configures.
- Dev dependencies now test the new lines: `@astrojs/react` `^7.0.0`,
  `@astrojs/starlight` `^0.42.4`, `astro` `^7.3.4`, `react` / `react-dom` /
  `@types/react` `^19.3.0`, `@typescript-eslint/*` `^8.70.1` and `globals`
  `^17.12.0`, all matching `fa-ui-m8`. `@types/react-dom` `^19.3.0` is now
  declared: it is a required peer of `@astrojs/react`, which npm used to
  install on its own.

### Added

- **A tree that breaks a declared range fails the build.**
  `scripts/verify-dependency-compat.mjs` (`npm run verify:dependency-compat`)
  and `tests/dependency-compat.test.ts`, byte-identical across the fleet's
  six npm repositories and first shipped in `@mano8/astro-ui-m8` `1.5.3`.
  The gate reads `npm ls --all --json --long` with peer edges forced on. It
  names every installed package outside a range declared on it, and every
  missing required dependency or peer outside an optional platform binary.
  CI runs it after `npm ci`.
- **`.npmrc` with `legacy-peer-deps=true`**, byte-identical fleet-wide. npm
  and Dependabot never refuse to resolve on a peer conflict, and the gate
  above enforces the ranges instead.

## 2.7.1

Tracks the published `@mano8/astro-ui-m8` `1.5.2` (`B39-astro-ui-changelog-release`,
finding `G38`): the shared UI package's first tarball to ship its changelog.
A patch, because the only shipped change is `package.json`'s dependency floor;
the supported backend contract stays `fa-auth-m8@2.0`, range
`>=2.0.0 <3.0.0`, and the tested service version stays `2.2.3`.

### Added

- **A lock that does not pin every package fails the build**
  (`B34-npm-lock-integrity-guard`, finding `G34`(b)).
  `scripts/verify-lock-integrity.mjs` (`npm run verify:lock-integrity`)
  refuses a `package-lock.json` below `lockfileVersion` 3, or one with any
  entry that lacks `integrity` or `resolved`, carries a non-`sha512` hash,
  resolves outside `https://registry.npmjs.org/`, or is a link or `file:`
  source, and names every offending key. `npm ci` installs an entry with no
  `integrity` without checking a hash and says nothing, which is how `G33`
  went unseen. CI runs it before `npm ci` in every job that installs.
  `tests/lock-integrity.test.ts` proves each refusal against a fixture lock
  and asserts this repository's own lock passes. The script is
  dependency-free and byte-identical in the fleet's six npm repositories.
  This lock already passed; the fixtures prove the red path. Only
  `package.json`'s `scripts` gains an entry, so no release is owed.

### Changed

- `@mano8/astro-ui-m8` floor `^1.5.1` → `^1.5.2` in `dependencies`, the
  newest published release (§0.5's explicit-pin rule). The lock moves that
  one entry, with its registry `resolved` and `sha512` `integrity`.

### Security

- **`devalue` moves past the moderate advisory GHSA-9rgm-9g3h-6x36**
  (`B35-astro-auth-devalue`, finding `G35`). The lock resolved `devalue`
  `5.8.1`, a dev-only transitive of `astro` and `@astrojs/react`, where the
  sibling plugins already had `5.9.x`. `npm audit fix --package-lock-only`
  moved exactly that one entry to `5.9.4`, with its `resolved` and `sha512`
  `integrity`. Nothing else in the lock changed, `package.json` did not
  change, and `npm audit` now reads 0 at every severity. The lock does not
  ship in the tarball, so no release is owed.
- **The publish job verifies the lock before it installs**
  (`B37-publish-lock-guard`, finding `G36`). `B34` guarded every `CI.yaml`
  job but not the one that holds `id-token: write` and builds the tarball,
  and the environment's `tag:v*` rule matches a tag by name, not by where it
  points. `npm-publish.yml` now runs `npm run verify:lock-integrity` before
  `npm ci`, and `tests/publish-workflow.test.ts` holds the order.

## 2.7.0

Tracks the published `fa-auth-m8` `2.2.3` issuer release. The supported backend
contract stays `fa-auth-m8@2.0`, range `>=2.0.0 <3.0.0` — no contract repoint,
so this is not a major; a minor rather than a patch on the same reasoning as
`2.5.0` and `2.6.0` (an exported compatibility constant changes value).

### Changed

- `FA_AUTH_M8_TESTED_SERVICE_VERSION` and `package.json`'s
  `faAuthM8.testedServiceVersion` move `2.2.1` → `2.2.3`
  (`B31-plugin-tracking-tail`, finding `G32`). Read from `v2.2.1` to `v2.2.3`
  on the issuer, nothing this plugin models moved: `2.2.2` is the Debian patch
  layer, and `2.2.3` pins the PostgreSQL session clock to UTC, migrates
  timestamps to `timestamptz`, and has `GET /users/`, `GET /sessions/` and the
  privileged-action audit list validate each row through the `*Public` model
  they already declared — the same payload shapes. Timestamps now always carry
  a UTC offset; this package types them as strings, so both forms parse.
- `README.md` and `REPOSITORY_CONTEXT.md` name `2.2.3`.

### Unchanged, deliberately

- `FA_AUTH_M8_MIN_SERVICE_VERSION` stays `2.0.0` and the contract stays
  `fa-auth-m8@2.0`, for the reason `2.5.0` recorded: nothing on the `2.x` line
  has touched the API contract this plugin speaks.

### Security

- **npm is reached only from a published release**
  (`B30-pre-publish-hardening` leg 5, finding `G25`). `npm-publish.yml` ran
  `npm publish` on any `workflow_dispatch`, from any branch, into an `npm`
  environment with no protection. A dispatch now
  runs `npm publish --dry-run`; a release fails unless its tag, with the `v`
  stripped, is `package.json`'s `version`; and the environment links
  `@mano8/astro-auth-m8` instead of the retired `@fa-m8/` scope.
  `tests/publish-workflow.test.ts` locks each rule. The operator's `v*` tag
  policy on the `npm` environment is the platform half of the same rule.

## 2.6.0

Tracks the `fa-auth-m8` `2.2.1` issuer release. The supported backend contract
stays `fa-auth-m8@2.0`, range `>=2.0.0 <3.0.0` — no contract repoint, so this
is not a major; a minor rather than a patch on the same reasoning as `2.5.0`
(an exported compatibility constant changes value).

### Changed

- `FA_AUTH_M8_TESTED_SERVICE_VERSION` and `package.json`'s
  `faAuthM8.testedServiceVersion` move `2.2.0` → `2.2.1`. `2.2.1` is a patch on
  the issuer's `J1` line: its bundled `init-keys.sh` now verifies the
  `ACCESS_KEY_ID` / public-key `kid` binding on a keys-exist rerun instead of
  skipping it. That is provisioning tooling — nothing the issuer serves over
  HTTP changes, and no dependency floor moves — so this release exists only to
  keep the tracked version in step with the fleet's compose pins.
- `README.md` and `REPOSITORY_CONTEXT.md` name `2.2.1`; the latter had still
  read `2.0.0` after `2.5.0` moved the module and `README.md`.

### Unchanged, deliberately

- `FA_AUTH_M8_MIN_SERVICE_VERSION` stays `2.0.0`, for the reason `2.5.0`
  recorded: nothing on the `2.x` line has touched the `fa-auth-m8@2.0` API
  contract this plugin speaks.

## 2.5.0

Tracks the published `fa-auth-m8` issuer release. The supported backend
contract stays `fa-auth-m8@2.0`, range `>=2.0.0 <3.0.0` — no contract repoint,
so this is not a major.

### Changed

- `FA_AUTH_M8_TESTED_SERVICE_VERSION` and `package.json`'s
  `faAuthM8.testedServiceVersion` move `2.0.0` → `2.2.0`, the current published
  `fa-auth-m8` release. `2.1.0` shipped the JWKS `kid`/key-binding remediation
  (audit `J1`–`J4`: `ACCESS_KEY_ID` must be the DER fingerprint of the key it
  labels, a single canonical `kid` derivation, a dual-key JWKS overlap window,
  and `Cache-Control`/`ETag` on the JWKS response); `2.2.0` realigns the issuer
  onto `auth-sdk-m8 3.2.0`, the consumer half of `J3`.
- `README.md`'s backend-contract section reworded to say the package *tracks*
  `2.2.0` rather than claiming a live integration run against it.

### Unchanged, deliberately

- `FA_AUTH_M8_MIN_SERVICE_VERSION` stays `2.0.0`. None of `2.1.0` or `2.2.0`
  touches the `fa-auth-m8@2.0` API contract this plugin speaks, so raising the
  floor would reject backends the plugin still works against — and per this
  file's own versioning rule a backend contract repoint is always a major.
  The `J1`–`J4` fixes are issuer-side key handling, invisible across the HTTP
  contract.

## 2.4.1

No behaviour or public API changes; the supported backend contract stays
`fa-auth-m8@2.0`, range `>=2.0.0 <3.0.0`. Aligns shared devDependencies with
`astro-ui-m8` and brings each to the newest version compatible with the rest
of the toolchain.

### Changed

- Bumped shared dev tooling: `@astrojs/react`, `@astrojs/starlight`,
  `@eslint-react/eslint-plugin`, `@tanstack/react-query` (also widened from an
  exact `5.101.1` pin to `^5.102.8` in `peerDependencies`/`devDependencies`,
  matching `astro-ui-m8`'s range style), `@tanstack/react-table` (`^8.21.3`,
  closing the drift against `astro-ui-m8`), `@types/node`, `@types/react`,
  `@typescript-eslint/eslint-plugin`, `@typescript-eslint/parser`,
  `@vitest/coverage-v8`, `astro`, `eslint`, `globals`, `jsdom`, `react`,
  `react-dom`, `vitest`, and the `esbuild` override.
- `typescript` stays at `^5.9.3`: the latest `@typescript-eslint/parser`
  declares a peer ceiling of `<6.1.0` and there is no stable 6.x release yet.
- `@tanstack/react-table` stays on the newest 8.x rather than 9.x: v9 changed
  its generic type system and breaks `astro-ui-m8`'s shared data-table block;
  migrating is deferred rather than folded into this bump.

## 2.4.0

No code behaviour changes; the supported backend contract stays
`fa-auth-m8@2.0`, range `>=2.0.0 <3.0.0`. This release exists to give the
fleet a published version to pin against, because what moves here is a
**commitment**, not an implementation: `./authorization` stops being an
internal module that siblings happen to be able to reach and becomes a
supported cross-plugin import surface, with a gate holding it to the purity
that promise depends on. A consumer that only reinstalls gets byte-identical
runtime behaviour — the point of the bump is that `^2.4.0` is now the range
that *means* "this package guarantees the shared hierarchy".

### Changed

- **`./authorization` is now the fleet's shared role hierarchy** (remediation
  `W7.7`, decision 4). Nothing in the published surface changes: the module,
  its four exports and their behaviour are exactly as `2.3.0` shipped them.
  What changes is its standing. The fleet's `no-cross-plugin-import` gate
  (`C12`, `scripts/verify-fleet-gates.mjs`, carried byte-identically by all
  four plugins) now exempts this one exact specifier, so a sibling plugin can
  import the hierarchy instead of re-implementing it and pinning the copy with
  an agreement test — which is how `RBAC-06`, one hierarchy, becomes literally
  true again. Every other subpath of this package stays refused.
  A new `authorization-purity` gate makes the exemption conditional rather than
  a blanket trust: it resolves what this package publishes for
  `./authorization`, walks its import closure, and fails on React, on any bare
  dependency other than `zod`, or on any read of a runtime global. It runs here
  against this repository's own build, so keeping the module framework-neutral
  and effect-free is now a gated obligation of this repository — recorded in
  `REPOSITORY_CONTEXT.md` and in the module's own header, so it survives the
  next person who edits it.

## 2.3.0

Additive only; the supported backend contract stays `fa-auth-m8@2.0`, range
`>=2.0.0 <3.0.0`. A consumer already on `^2.2.0` resolves this release without
a manifest change; the fleet raised its floor to `^2.3.0` anyway, because the
refresh coordination below is behaviour its consumers depend on rather than an
optimisation they can afford to miss.

### Fixed

- **The two refresh paths are coordinated** (remediation `W3.1`).
  `AuthProvider`'s bootstrap called `refreshToken()` directly, bypassing the
  `runRefresh` single-flight guard in `tokenStore.ts` that `client.ts`'s own
  `401`-triggered refresh uses. Two independent guards over one *rotating*
  token let a page mounting both paths against one expired token issue two
  rotations — which `fa-auth-m8` correctly reads as token reuse and answers by
  revoking every session for that account. `bootstrapSession()` now goes
  through `runRefresh`, so whichever path reaches it first performs the
  request and the other piggybacks on its resolved token. The existing
  `bootstrapFailureUntil` cooldown is untouched; it is a separate concern
  layered on top.
- **A transient failure no longer poisons the session hint.** The bootstrap
  catch recorded "no session" on *any* error, and the hint has no expiry, so a
  single `500` or one offline load made every later page load skip its refresh
  and left a validly signed-in user looking signed out until they signed in by
  hand. Only a `401` records the negative now; every other failure keeps the
  retryable cooldown, which lapses and recovers on its own.
- **A session established outside `AuthProvider.login` clears the hint.** The
  plugin's own `CallbackView` — and, more to the point, `fa-ui-m8`'s
  `useGoogleLogin`, which calls `exchangeGoogleCode` + `setToken` directly and
  then hard-navigates — never reached the provider's `login`, so a Google
  sign-in after any earlier `401` landed on a page that skipped its bootstrap
  and rendered as signed out. Rather than patch each UI, the hint now lives
  beside `setToken`/`clearToken` at the points that actually establish or
  destroy a session: login, logout, an honoured `refreshToken` (the only auth
  call the sibling plugins make, through `installFaAuthBrowserAdapter`), a
  completed OAuth exchange, and `client.ts`'s `401`-triggered rotation. Every
  consumer is covered with no host change.
- **Every Web Storage access is guarded.** These are core sign-in paths, so an
  environment with no `localStorage` — or one refusing access to it — must lose
  the optimisation and never the sign-in.

### Added

- **A negative-only session hint** (`src/runtime/sessionHint.ts`, remediation
  `W3.2`). The provider's bootstrap called `refreshToken()` unconditionally on
  every page load, including for a browser with no session at all.
  `fa-auth-m8`'s `refresh_token` cookie is `HttpOnly`, so this runtime cannot
  read it to find out, and `fa-auth-m8` behaviour changes were out of scope —
  hence a client-owned substitute that only ever records the *negative*. It is
  cleared by default and on a successful login or bootstrap, and set only once
  a bootstrap refresh has actually been refused, or on logout.
  `bootstrapSession()` then skips the refresh call outright, with no network
  request. An unset hint still always attempts the refresh exactly as before,
  so a browser carrying a still-valid cookie from before this release is never
  signed out on a guess. **This adds one `localStorage` key**, which is why
  this release is a minor rather than a patch.

### Changed

- **`AuthProvider` is split into an outer component and `AuthProviderInner`**,
  the inner one rendered inside `AuthQueryProvider` so it can reach
  `useQueryClient()`. A new `applyUser` callback replaces every direct
  `setUser` call and additionally seeds
  `queryClient.setQueryData(authKeys.profile(), profile)`, so a screen's own
  `useProfile()` reads the provider's already-resolved profile from cache
  instead of firing a second identity request for one answer.
- Internal only: the tarball smoke test resolves the npm CLI on POSIX, and the
  registry command fixture is aligned with `@mano8/astro-ui-m8` `1.5.0`.

## 2.2.0

Additive only; the supported backend contract stays `fa-auth-m8@2.0`, range
`>=2.0.0 <3.0.0`.

### Added

- **`AuthErrorBoundary` from `./react`**, with a safe default fallback, custom
  fallback and reporting hooks, retry support, and reset keys. Every starter
  island root now mounts beneath this boundary so a render failure leaves a
  usable recovery surface instead of a blank login, signup, callback, account,
  or logout region.
- **A dev-only `/_preview` gallery** for exercising every auth island against a
  deterministic in-browser service stub. Run it with `npm run preview:dev`;
  `npm run preview:build` typechecks and bundles the same gallery in CI.
- **Standalone package-consumer gates** for generated registry skins and the
  packed tarball, plus fleet-alignment and registry-drift checks in CI.

### Changed

- Raised the runtime dependency on `@mano8/astro-ui-m8` from `^1.4.2` to
  `^1.5.0`, the published shared-UI release required by the registry gates.
- Expanded linting to the maintained repository surface and kept development
  dependencies inside the high-severity audit that protects the build and
  signing environment.

## 2.1.0

Additive only; the supported backend contract stays `fa-auth-m8@2.0`, range
`>=2.0.0 <3.0.0`.

### Added

- **`RequireRole minimumRole`**, an explicit minimum-role mode:
  `minimumRole="admin"` renders when the signed-in role meets or exceeds
  `admin` on the ordered hierarchy. It decides identically to
  `roles={["admin"]}` — each array entry has been a floor since 2.0.0 — but
  says what the backend dependency says instead of reading as exact membership,
  so a consumer expressing a single floor no longer hand-enumerates a role
  array. `roles` is unchanged and stays for guards that accept several
  unrelated tiers; `superuser` remains the separate dual-evidence gate. A guard
  may carry more than one mode and grants on the first that holds; one carrying
  no mode grants nothing, as before.
- **`hasMinimumRole`, `hasSuperuserPrivileges`, `privilegeClaimsAreConsistent`
  and `ORDERED_ROLES` re-exported from `./react`**, as the same bindings the
  `./authorization` subpath exports — not a second implementation. Gating
  something that is not a subtree (a menu entry, a row action, a `disabled`
  attribute) now reaches the comparison from the subpath the guard already
  comes from.

### Changed

- `security-panel` gates its audit-log read with `minimumRole="admin"` rather
  than `roles={["admin"]}`. Behaviour is identical; the copied file and the
  `registry/r` output both change, so a consumer re-adding the block picks up
  the new spelling.
- `compatibility.test.ts` now pins the published `faAuthM8` package-metadata
  block against the `compatibility.ts` constants, so the machine-readable half
  of the contract claim cannot drift from the half the browser preflight
  enforces.

## 2.0.0

Aligns the plugin with the `fa-auth-m8@2.0` contract (service `2.0.0`,
supported range `>=2.0.0 <3.0.0`). **A `1.x` host cannot talk to a `2.0.0`
backend and a `2.0.0` host cannot talk to a `1.x` backend** — upgrade both
together.

### Breaking

- **Supported backend contract is now `fa-auth-m8@2.0`**, range
  `>=2.0.0 <3.0.0` (was `fa-auth-m8@1.0`, `>=1.0.0 <2.0.0`). `compatibility.ts`
  constants, the `faAuthM8` package metadata block, and the README all move
  together.
- **`is_superuser` is no longer accepted on user creation.** It was removed from
  `UserCreateSchema` and from the admin create form. `fa-auth-m8` 2.0.0 derives
  the flag server-side from `role` and returns `422` on *any* submitted
  `is_superuser` — `true` or `false`. It remains on `UserPublic` as a response
  field, because the superuser predicate requires both claims as evidence.
- **`RequireRole roles={...}` is now an ordered-hierarchy check, not exact
  membership.** `roles={["admin"]}` now also admits a `superadmin`. Previously a
  superadmin was denied every admin-tier surface. If you relied on exact-role
  matching, compare `user.role` yourself.
- **`RequireRole superuser` now requires dual evidence.** It grants only when
  `role === "superadmin"` **and** `is_superuser === true`, via
  `hasSuperuserPrivileges`. A row carrying an inconsistent pair (possible on
  data written before 2.0.0's consistency constraint) is now denied instead of
  granted on the flag alone.
- **`PATCH /users/update/{id}/` now parses as `UserAuthorizationUpdate`**
  (`UserPublic` plus required `auth_generation` and `revocation_enqueued`).
  `useUsers().update` returns `Promise<UserAuthorizationUpdate>`; anything typed
  against `UserPublic` needs widening.
- **`ApiKeyPublic` / `ApiKeyCreated` gained required `access_mode` and
  `audiences`.** Both schemas are `.strict()`, so a `1.x` backend response no
  longer parses.
- **Registry block change (affects copied files):** `errorMessage(error,
  fallback)` in `registry/blocks/account/account-crud.tsx` now returns a
  `ToastNotification` (`{ title, description? }`) instead of a `string`. If you
  copied the account blocks at `1.x` and re-add them, update call sites from
  `accountToast.error({ title: errorMessage(e, f) })` to
  `accountToast.error(errorMessage(e, f))`.

### Added

- `./authorization` subpath: `hasMinimumRole`, `hasSuperuserPrivileges`,
  `privilegeClaimsAreConsistent`, `ORDERED_ROLES` — the TypeScript mirror of
  `auth_sdk_m8/authorization.py`, and the only place this package encodes the
  role hierarchy or the `role`/`is_superuser` invariant.
- `./errors` subpath: `describeApiError(error, fallback)`, mapping the 2.0.0
  authorization, rate-limit and retention error contracts to operator-readable
  `{ title, description? }`. `409 last_superuser_required` is labelled and the
  raw token never surfaces; `429` (not attempted) and `503` (outcome unknown,
  do not retry) are kept distinct; a `400` retention-floor rejection is
  surfaced verbatim rather than pattern-matched.
- Wrappers and hooks for the five new 2.0.0 admin routes: `useAdminApiKeys`
  (superadmin list/revoke of another user's keys, metadata only),
  `useAuditLog` (admin-tier privileged-action trail), `useSecurityPurges`
  (superadmin retention purges). `GET /security/superuser-probe` is
  deliberately not wrapped — it is the `security-tests-m8` harness canary.
- `security-panel` registry item, carrying both admin tiers behind the two
  different predicates the service uses: the audit-log read behind
  `RequireRole roles={["admin"]}` (role hierarchy) and both purges behind
  `RequireRole superuser` (dual evidence).
- `AccountTab.minRole` on `account-dashboard`, so an admin-tier tab is
  representable in the account shell alongside the existing `superuserOnly`.
- `is_active` on `UserUpdateSchema`, plus an admin Status control behind a
  dedicated confirmation naming the consequence (generation bump, session
  revocation, and on deactivation an API-key revocation that reactivation does
  not undo). It submits as its own isolated mutation, never bundled into a
  general field edit.
- Revocation handling: a `revocation_enqueued: true` response invalidates the
  affected auth caches and emits `AUTH_REVOCATION_EVENT`. A mounted
  `AuthProvider` re-reads the profile for the signed-in principal, raising
  `loading` so guards fall back instead of rendering privileged UI from
  superseded claims. The backend remains the authority; this only stops a stale
  client view outliving the change.
- Automatic compatibility preflight: `installFaAuthBrowserAdapter` calls the
  public `GET {apiBase}/meta` once per install and **warns** on a contract or
  version mismatch. It is advisory and fire-and-forget — it never blocks or
  fails adapter setup, and a fetch failure is ignored. Hosts that want to fail
  closed can still call `assertFaAuthM8Compatibility` themselves. Note this
  adds one unauthenticated request per page load, including for anonymous
  visitors.
- `access_mode` and `audiences` columns plus explicit creation controls on the
  owner-facing API-keys panel.

### Fixed

- The compatibility preflight now checks the issuer id on the nested
  `GET /meta` `contract` object, not only its version. Every M8 service serves
  the same payload shape from the shared `mount_service_meta` helper, so a host
  pointed at the wrong sibling was previously reported compatible whenever the
  contract versions happened to match.
- `403` is now titled by status (`Not permitted`) with the backend's readable
  detail as the description, instead of asserting a role-change cause that was
  wrong for an audit-log or purge `403`.
- Test fixtures no longer certify an impossible `role: "admin"` /
  `is_superuser: true` pair as a superuser.

### Internal

- The 100% coverage gate now measures `src/runtime/react/**` and
  `src/runtime/hooks/**`, which were previously excluded — including
  `RequireRole` and the hook layer that carries revocation handling.

## 1.5.0 and earlier

See the Git history and GitHub releases for `v1.5.0` and prior tags; this file
was introduced with the `2.0.0` release.
