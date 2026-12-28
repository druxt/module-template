# Releasing

The package publishes to npm from `.github/workflows/release.yml`. Nobody runs `npm publish` by hand, except once for the first version. A module made from this template inherits the workflow, and turns it on with the [one-time setup](#one-time-setup). The template itself releases nothing.

| Channel     | npm dist-tag | Version                | When it publishes                                                                              |
| ----------- | ------------ | ---------------------- | ---------------------------------------------------------------------------------------------- |
| Development | `dev`        | `1.0.0-dev.<date>`     | A push to a release branch that changes a changeset                                            |
| Alpha       | `next`       | `1.0.0-alpha.<number>` | When you merge the version pull request, in [prerelease mode](#alphas-before-a-stable-release) |
| Stable      | `latest`     | `1.0.0`                | When you merge the version pull request                                                        |

A new module starts with development and stable releases. Alphas are off until you turn them on.

A release branch ends in `.x`, such as `0.x` or `1.0.x`. The workflow matches them by pattern, so a branch cut on demand releases too. Set `baseBranch` in `.changeset/config.json` to the branch your releases come from.

## Changesets

`npm run changeset` records a change, and which part of the version it moves. Commit the file it writes with the change. The first changeset sets the first version: from `0.0.0`, a minor one gives `0.1.0` and a major one gives `1.0.0`.

## Development releases

A push to a release branch that adds or changes a changeset cuts a snapshot and publishes it under the `dev` tag:

```bash
npm install --save-exact <package>@dev
```

A snapshot version reads `0.1.0-dev.20261030024907`: the version the pending changesets add up to, then the tag and a timestamp. Nothing is committed, no git tag is made, and `latest` does not move. A changeset that releases nothing, such as an empty one, cuts no snapshot. Neither does an edit to a changeset that an alpha already has, so give a new change a new changeset.

To follow the channel on a site, let Renovate track the tag:

```json
{
  "packageRules": [{ "matchPackageNames": ["<package>"], "followTag": "dev" }]
}
```

## Stable releases

1. Merge pull requests that carry a changeset.
2. The workflow opens a pull request titled `chore(release): version packages`, and keeps it up to date. It holds the version bump and the changelog entry.
3. Merge that pull request when the release is ready. This is the release decision.
4. The push that follows publishes the new version to `latest`. Where the `release` environment has a reviewer, it waits for them first. It also creates a `<package>@<version>` tag, with a GitHub Release whose notes are that version's CHANGELOG entry.

A release from an older major's branch publishes under its own tag: `1.9.1`, cut on `1.x` after `2.0.0`, goes to `latest-1`. GitHub does not mark its Release as the latest one.

## Alphas before a stable release

Skip this if development and stable releases are enough.

1. **Start.** On a branch, run the command below, and merge the `.changeset/pre.json` it writes:

   ```bash
   npx changeset pre enter alpha
   ```

2. **Release alphas.** Follow the steps for a stable release. The version pull request now says `(alpha)` in its title, and merging it publishes `1.0.0-alpha.0`, then `1.0.0-alpha.1` and so on, under `next`. `latest` does not move, and development releases carry on.
3. **Finish.** On a branch, run the command below, and merge the change it makes. The next version pull request has the stable version, and removes `pre.json`:

   ```bash
   npx changeset pre exit
   ```

A changeset keeps its file after an alpha has it, because the stable version needs it. Don't delete those files, or `pre.json`, once an alpha is out. Before the first alpha you can change your mind by deleting `pre.json`.

Ask people to install an alpha with `npm install --save-exact <package>@next`. A range such as `^1.0.0-alpha.0` also takes a development version, because `dev` sorts after `alpha`.

## Build and publish jobs

| Job                | Runs repository code                                   | Can write to the repository           | Can publish to npm |
| ------------------ | ------------------------------------------------------ | ------------------------------------- | ------------------ |
| `snapshot`, `pack` | Yes, install scripts included                          | No                                    | No                 |
| `version`          | Only the changesets tooling, installed without scripts | Yes, to open the version pull request | No                 |
| `dev`, `release`   | No, they check out nothing                             | `release` creates the tag and Release | Yes                |

The build jobs end by packing a tarball, and the publish jobs hand that tarball to npm. A fork's own pushes skip the workflow.

A pull request that changes the release tooling rehearses the `snapshot` job only, so code in a pull request never runs with publishing rights. With no changeset pending, it packs the version as it is.

## The pre-publish gate

`npm run release:check` runs before every publish. It refuses a release when:

- a dependency resolves only on the author's machine, such as `link:`, `workspace:` or `../helper`
- npm already has the version
- the version is at or below the highest stable one npm has for its major. A prerelease is compared by its numbers alone, never with another prerelease
- an entry in `files` was not built

## Running a release again

Rerun **all** jobs, not only the failed one. The `pack` job chooses the dist-tag, so a rerun of the failed job alone keeps the old choice.

A rerun can't publish an alpha once a newer one has `next`. It stops, and the newer alpha has the same changes.

A version counts as released once npm has it and its GitHub Release exists. If a run stops between the two, the rerun skips the publish and creates the missing Release.

## One-time setup

Publishing uses npm trusted publishing, so there is no npm token to store or rotate. Until the setup is complete the workflow stops after packing: the tarball it would have published is attached to the run as an artifact, and nothing reaches npm.

1. **Publish the first version by hand.** A package that does not exist on npm yet cannot name a trusted publisher. Merge the first changeset, download the `dev-package` artifact from the Release run that follows, and publish the tarball in it:

   ```bash
   npm publish ./<tarball>.tgz --tag dev --access public
   ```

   GitHub keeps the artifact for seven days. If it is gone, rerun all jobs of an earlier run that had it. With no such run, pack one yourself from a clean checkout of the release branch: `npm ci`, `npm run build`, then `npm pack`. By then its version is a release, so publish it with the tag that release takes: `next` for an alpha, or `latest`. The next changeset brings the first `dev` version.

   npm gives a package's first version the `latest` tag too, whatever `--tag` says. The first stable release takes `latest` over. If alphas come first, move it after the first one: `npm dist-tag add <package>@1.0.0-alpha.0 latest`.

2. **Name the trusted publisher.** On the npm website, open the package, then **Settings**, then **Trusted publisher**. Choose GitHub Actions, and enter the organization, the repository and the workflow filename `release.yml`. Leave the environment empty, because the `dev` job publishes without one. Under **Allowed actions**, tick **Allow npm publish**: the workflow publishes directly, and a publisher limited to staged publishing refuses it.
3. **Limit the `release` environment**, if you want to. GitHub creates it at the first publish, with no limits, so merging the version pull request is the whole decision. Under the repository's **Settings**, then **Environments**, you can allow the branch pattern `*.x` alone, or add a reviewer who approves each publish.
4. **Give the workflow a GitHub App** with read and write access to **Contents** and **Pull requests**, installed on the repository. Store its ID as the repository variable `RELEASE_APP_ID` and its private key as the secret `RELEASE_APP_PRIVATE_KEY`. GitHub doesn't run checks on a pull request opened with the workflow's own token, so a protected branch would never see them pass.
5. **Turn publishing on.** Set the repository variable `NPM_PUBLISH` to `true`.
