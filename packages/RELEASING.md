# Releasing the SDKs

Seven packages, one set of test vectors. Nothing is published by merging: every release is a deliberate step.

| Language | Package | Where | State |
|---|---|---|---|
| TypeScript | `@oryne/agent`, `@oryne/merchant`, `@oryne/core`, `@oryne/mcp` | npm | published, **Publish packages** workflow |
| Python | `oryne` | PyPI | published, **python** workflow |
| Go | `github.com/m2moryne/Oryne/packages/go` | Go module proxy | **published**: tag `packages/go/v0.1.0-beta.1` |
| Rust | `oryne` | crates.io | **published**: `0.1.0-beta.1` |
| PHP | `oryne/oryne` | Packagist | mirror ready, **needs you to submit it** (below) |
| Java | `org.oryne:oryne` | Maven Central | release workflow ready, **needs accounts** (below) |

The four new SDKs are `0.1.0-beta.1`. A pre-release is never picked up by default, so only developers who ask for
it get it: that is the point of a first round of testers.

## Before any release

1. Everything is on `master` and the `ci-passed` check is green. CI runs every language's tests against
   `packages/fixtures/conformance.json`, generated from the Python reference SDK. If you change the reference, run
   `PYTHONPATH=packages/python/src python packages/fixtures/generate.py` and commit the result; CI fails until you do.
2. The version in the package's own file is the one you mean to ship (`Cargo.toml`, `pom.xml`; Go, PHP and Packagist
   read it from a git tag).

## Go: a tag

```sh
git tag -a packages/go/v0.1.0-beta.2 -m "Oryne Go SDK 0.1.0-beta.2"
git push origin packages/go/v0.1.0-beta.2
```

The module is in a subdirectory, so the tag carries the path. Developers run
`go get github.com/m2moryne/Oryne/packages/go@v0.1.0-beta.2`. The proxy keeps a version for good, so tag only when
you mean it.

## Rust: the `rust-release` workflow

Bump `version` in `packages/rust/Cargo.toml`, merge, then run **rust-release** from the Actions tab. It tests, then
runs `cargo publish` with the repository secret `CARGO_REGISTRY_TOKEN`. That secret is not kept: add it before a
release and delete it after, or (better) switch to crates.io **trusted publishing**: on crates.io open the crate's
Settings, Trusted Publishing, add this repository with workflow `rust-release.yml`, then remove the `env:` token from
the workflow. A published version can be yanked, never replaced.

## PHP: Packagist, from the mirror

Packagist needs `composer.json` at a repository's root, so PHP is published from the read-only mirror
<https://github.com/m2moryne/oryne-php>, which holds `packages/php` and is already seeded with `v0.1.0-beta.1`.

**You do once:** sign in to <https://packagist.org> with GitHub, press **Submit**, and give the repository address
`https://github.com/m2moryne/oryne-php`. Packagist reads each version from the mirror's git tags.

**To keep it up to date,** the `php-mirror` workflow splits `packages/php` and pushes it. Push a tag such as
`php/v0.1.0-beta.2` and the mirror gets the new code and the tag `v0.1.0-beta.2`. It needs a secret
`PHP_MIRROR_TOKEN`: a fine-grained personal access token (resource owner `m2moryne`, only the repository
`oryne-php`, permission **Contents: Read and write**), made at
<https://github.com/settings/personal-access-tokens/new>. (GitHub deploy keys are switched off for the organisation.)
Turn on Packagist's GitHub hook (the package page offers it) so new tags appear on their own.

## Java: Maven Central

The build is ready: `mvn -Prelease deploy` makes the library, sources and javadoc jars, signs them, and uploads them,
and the `java-release` workflow does that from secrets. What needs you, once:

1. **Account.** Sign in at <https://central.sonatype.com> (GitHub login works).
2. **Namespace.** Add the namespace `org.oryne`. Central shows a verification key; create a DNS **TXT** record on
   `oryne.org` whose value is that key (at the apex, `oryne.org`), then press **Verify**. This proves you own
   the domain.
3. **Signing key.** `gpg --full-generate-key` (RSA 4096, no expiry or a long one), then publish the public half:
   `gpg --keyserver keyserver.ubuntu.com --send-keys <KEY_ID>`.
4. **Token.** In the portal's account page, **Generate User Token**. It gives a username and a password.
5. **Secrets** in this repository (Settings, Secrets and variables, Actions):
   `CENTRAL_USERNAME`, `CENTRAL_PASSWORD` (from step 4), `GPG_PRIVATE_KEY`
   (`gpg --armor --export-secret-keys <KEY_ID>`), `GPG_PASSPHRASE`.

Then run **java-release**. The first upload is validated and held for you to press **Publish** in the portal.

## What developers see

Each package's README is its front page: install, pay, connect, get paid, and how it is tested. They are identical in
structure on purpose, so a developer who has read one has read them all.
