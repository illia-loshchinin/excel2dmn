# Releasing

`excel2dmn` is published to npm automatically by GitHub Actions. Pushing a
version tag (`v*`) triggers the [`release.yml`](.github/workflows/release.yml)
workflow, which runs the tests and publishes to npm over **OIDC Trusted
Publishing** — no tokens are stored anywhere, and each release gets a signed
**provenance** attestation. It also creates the GitHub Release, with the package
tarball and its [SLSA](https://slsa.dev/) Build L3 provenance attached.

## TL;DR

```bash
# 1. commit your code changes
git add -A
git commit -m "fix: <what changed>"

# 2. bump the version (creates a commit + a matching git tag)
npm version patch        # 0.1.0 -> 0.1.1   (see "Choosing the bump" below)

# 3. push the branch AND the tag
git push --follow-tags
```

The tag push starts the Release workflow. Watch it under the repo's **Actions**
tab; a green check means the new version is live on npm and its GitHub Release
exists.

## Choosing the bump

Follow [semantic versioning](https://semver.org/):

| Command             | Example        | Use when                                            |
| ------------------- | -------------- | --------------------------------------------------- |
| `npm version patch` | 0.1.0 -> 0.1.1 | Bug fixes, docs, internal changes; no API change    |
| `npm version minor` | 0.1.1 -> 0.2.0 | New backwards-compatible features or config options |
| `npm version major` | 0.2.0 -> 1.0.0 | Breaking changes to the CLI, config, or output      |

`npm version` requires a **clean working tree** (commit or stash first). It
edits `package.json`, commits that change, and creates the `vX.Y.Z` tag in one
step, so the tag and the published version always match.

## What the Release workflow does

Triggered by a `v*` tag. The **build** job runs on a fresh Ubuntu runner:

1. **Checkout** the repo at the tagged commit.
2. **Setup Node 24** pointed at the public npm registry. Node 24 bundles npm 11,
   which Trusted Publishing needs (>= 11.5.1).
3. **`npm ci --ignore-scripts`** — clean, exact install from `package-lock.json`.
4. **`npm run lint && npm test`** — if either fails, the job stops and nothing
   is published. This is the safety gate.
5. **`npm run pack:release`** builds and verifies `excel2dmn-X.Y.Z.tgz` outside
   the working tree. npm ignores dependency overrides below the project root.
   The package therefore bundles ExcelJS and its locked production dependencies.
   The build records the exact `uuid` and `unzipper` versions in the bundled
   ExcelJS manifest and third-party notices. ExcelJS source is unchanged.
   Both the staging tree and a clean consumer install must pass the production
   audit at high severity. The check verifies the resolved versions and runs
   the installed CLI on the shipping example. Only a verified tarball is copied back.

The remaining jobs run on separate runners.

- **publish** downloads the archive and verifies the versioned filename and SHA-256
  against the build output. Only a tag push publishes the tarball to npm via
  OIDC with provenance and lifecycle scripts disabled. The build and tests run
  with read-only permissions. Manual backfills skip npm publication.
- **release** — creates the GitHub Release for the tag (title = tag, notes
  generated from merged PRs) if it doesn't exist yet, and uploads the tarball.
- **provenance** — the official
  [`slsa-github-generator`](https://github.com/slsa-framework/slsa-github-generator)
  signs SLSA Build L3 provenance for the tarball and uploads it to the release
  as `excel2dmn-X.Y.Z.tgz.intoto.jsonl`. This is what the OpenSSF Scorecard
  **Signed-Releases** check looks for. The generator is referenced by tag
  (`@v2.1.0`), not by commit SHA, because it verifies its own ref.

## Before you tag: checklist

- [ ] Tests pass locally: `npm test`
- [ ] Lint is clean: `npm run lint`
- [ ] Formatting is clean: `npm run format:check`
- [ ] Production dependencies are clean: `npm audit --omit=dev`
- [ ] `CHANGELOG.md`: rename `[Unreleased]` to the new version with today's date,
      add a fresh empty `[Unreleased]`, and update the compare links at the bottom
- [ ] `npm run pack:release` passes. Inspect the archive with `tar -tzf excel2dmn-X.Y.Z.tgz`.
- [ ] Working tree is clean (`git status`)
- [ ] The version you're about to publish does **not** already exist on npm

## Verifying a release

- **Actions tab:** the Release run is green.
- **npm:** <https://www.npmjs.com/package/excel2dmn> shows the new version with a
  green **Provenance** check.
- **Install test:** `npx excel2dmn@latest --help`.
- **GitHub Release:** has `excel2dmn-X.Y.Z.tgz` and
  `excel2dmn-X.Y.Z.tgz.intoto.jsonl` attached. To verify the provenance, download
  both and run
  [`slsa-verifier`](https://github.com/slsa-framework/slsa-verifier):

  ```bash
  slsa-verifier verify-artifact excel2dmn-X.Y.Z.tgz \
    --provenance-path excel2dmn-X.Y.Z.tgz.intoto.jsonl \
    --source-uri github.com/illia-loshchinin/excel2dmn \
    --source-tag vX.Y.Z
  ```

## Rolling back a bad release

npm versions are permanent, so "rollback" means pointing users at the previous good
version and stopping new installs of the bad one. `excel2dmn` is stateless and its config
format is versioned (`configVersion`), so older releases keep working with existing files.

1. **Point `latest` at the previous release** (needs publish rights; run from a logged-in
   shell). This step is required: until it runs, new installs still get the bad version.
   Re-running the Release workflow does not do it — a manual run builds and attests but never
   publishes or moves a dist-tag.

   ```bash
   npm dist-tag add excel2dmn@<previous-version> latest
   ```

2. **Deprecate the bad version** so installs warn, without breaking pinned users:

   ```bash
   npm deprecate excel2dmn@<bad-version> "Broken: <reason>. Use <previous-version>."
   ```

3. **Fix forward**: land the fix and publish a new patch version (never re-tag).
4. **Docker Sandbox users**: the image is pinned by ID in `.env`; rebuild from the previous
   tag (`git switch --detach v<previous-version>` then `bash ./excel2dmn-sandbox.sh init --build`).
5. **Verify**: `npx excel2dmn@latest --version` prints the previous version.

A config file written for a newer release (higher `configVersion`) is refused by an older
excel2dmn with an actionable error instead of being misread; lower `configVersion` or
remove the new options to use the older release.

## Adding provenance to an existing release

For a release published before provenance existed (e.g. `v1.0.0`), run the
Release workflow by hand: **Actions → Release → Run workflow**, enter the tag
(e.g. `v1.0.0`). It checks out that tag, runs lint and tests, packs the tarball
and attaches it plus its provenance to the existing release. It **never
publishes to npm**, and the tarball is rebuilt from the tag, so it may differ
byte-for-byte from the one npm already holds.

Because a manual run is started from `main`, its provenance names the `main`
branch as the build ref rather than the tag; verify it with
`--source-branch main` instead of `--source-tag`.

## Notes & gotchas

- **npm versions are permanent.** Once published, a version number can never be
  reused, even after `npm unpublish`. Never re-tag an existing version.
- **A plain `git push` does not push tags.** Use `git push --follow-tags` (or a
  separate `git push --tags`). Without the tag, the Release workflow won't run.
- **Republishing with no code change is allowed** but discouraged as a habit —
  it adds noise to the version history. If you do it (e.g. to validate the
  pipeline), say so in `CHANGELOG.md`.
- **Manual packaging.** Use `npm run pack:release` and keep the verified archive
  intact. Direct publication from the source directory is disabled. Tagged CI
  publishes the verified tarball with provenance.

## One-time setup (already done)

For reference, publishing works because:

- The npm package has a **Trusted Publisher** configured: GitHub Actions,
  `illia-loshchinin/excel2dmn`, workflow `release.yml`, action `npm publish`.
- `release.yml` has `permissions: id-token: write` for the OIDC handshake.
- `package.json` sets `publishConfig: { access: "public", provenance: true }`.

No `NPM_TOKEN` secret is required.
