# Releasing the SDKs

Seven packages, one set of test vectors. Nothing is published by merging: every release is a deliberate step.

| Language | Package | Where | Released by |
|---|---|---|---|
| TypeScript | `@oryne/agent`, `@oryne/merchant`, `@oryne/core`, `@oryne/mcp` | npm | **Publish packages** workflow (manual) |
| Python | `oryne` | PyPI | **python** workflow (manual) |
| Go | `github.com/m2moryne/Oryne/packages/go` | the Go module proxy | a git tag |
| Java | `org.oryne:oryne` | Maven Central | `mvn deploy` with a release profile (needs accounts, below) |
| PHP | `oryne/oryne` | Packagist | a read-only mirror repository (below) |
| Rust | `oryne` | crates.io | `cargo publish` (needs a token, below) |

## Before any release

1. Everything is on `master` and the `ci-passed` check is green. CI runs every language's tests against
   `packages/fixtures/conformance.json`, which is generated from the Python reference SDK. If you change the
   reference, run `PYTHONPATH=packages/python/src python packages/fixtures/generate.py` and commit the result;
   CI fails until you do.
2. The version in the package's own file is the one you mean to ship (`pom.xml`, `Cargo.toml`, `composer.json` has none:
   Packagist reads the git tag).
3. For a first round with a few developers, use a pre-release version (`0.1.0-beta.1`).

## Go: a tag

The Go module lives in a subdirectory, so its tags are prefixed with the path:

```sh
git tag packages/go/v0.1.0-beta.1
git push origin packages/go/v0.1.0-beta.1
```

Developers then run `go get github.com/m2moryne/Oryne/packages/go@v0.1.0-beta.1`. The proxy caches a version for
good, so tag only when you mean it. Ask `pkg.go.dev` to fetch it once at <https://pkg.go.dev/github.com/m2moryne/Oryne/packages/go>.

## Rust: crates.io

One-time: create an account at crates.io, verify your email, and make an API token with the `publish-new` and
`publish-update` scopes (<https://crates.io/settings/tokens>).

```sh
cd packages/rust
cargo login            # paste the token
cargo publish --dry-run
cargo publish
```

CI already runs `cargo package`, which catches missing metadata. A published version can be yanked but never replaced.

## Java: Maven Central

One-time, and the slowest part:

1. Make an account at <https://central.sonatype.com> and **verify the namespace `org.oryne`**. It asks for a DNS TXT
   record on `oryne.org`, which you control.
2. Make a GPG key for signing and publish its public half to a key server.
3. Generate a Central **user token** (the portal's account page) and put it, and the GPG key, in `~/.m2/settings.xml`.

Then add the release profile (sources jar, javadoc jar, signing, and the `central-publishing-maven-plugin`) to
`packages/java/pom.xml` and run `mvn -Prelease deploy`. Ask for this to be added when the accounts exist; the build
is already `-Xlint:all -Werror` clean on Java 17, 21 and 25.

## PHP: Packagist

Packagist needs `composer.json` at the root of a repository, so PHP is published from a read-only mirror of
`packages/php`:

1. Create an empty repository, for example `m2moryne/oryne-php`.
2. Mirror the subdirectory into it on every release:
   `git subtree split --prefix=packages/php -b php-release && git push git@github.com:m2moryne/oryne-php.git php-release:main`
   (a small workflow can do this on a tag).
3. Submit that repository once at <https://packagist.org/packages/submit>, and turn on the GitHub webhook so new tags
   appear on their own.
4. Tag the mirror (`v0.1.0-beta.1`); Packagist reads the version from the tag.

## What developers see

Each package's README is its front page: install, pay, connect, get paid, and how it is tested. They are identical in
structure on purpose, so a developer who has read one has read them all.
