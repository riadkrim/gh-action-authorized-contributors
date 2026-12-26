# gh-action-authorized-contributors

A GitHub Action that checks that commits come from authorized contributors.
It fails when a commit has an author who is not on your list.

## Setup

1. Add a `CONTRIBUTORS` file to your default branch, with one person per line:

   ```text
   # Lines that start with # are ignored
   Jane Doe <jane@example.com>
   ```

2. Then add the workflow `.github/workflows/contributors.yml`:

   ```yaml
   name: Contributors

   on: pull_request

   permissions:
     contents: read

   jobs:
     contributors:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v7
           with:
             fetch-depth: 0
         - uses: riadkrim/gh-action-authorized-contributors@main
   ```

`fetch-depth: 0` is required, because the action needs the full Git history.

## Settings

| Setting | Default | Description |
|---|---|---|
| `contributors_file` | `CONTRIBUTORS` | List of authorized people |
| `contributors_mapping_file` | `.mailmap` | Optional [Git mailmap](https://git-scm.com/docs/gitmailmap) for people with several names or emails |
| `check_author` | `true` | Check who wrote each commit |
| `check_committer` | `false` | Check who created or last changed each commit |
| `base` and `head` | Empty | Check the commits between these two points instead of those of the event |

Commits made on the GitHub website have `GitHub <noreply@github.com>` as committer.
Add it to your list if you turn on `check_committer`.

## Which commits are checked

| Event | Commits |
|---|---|
| Pull request or merge queue | All its new commits |
| Push to the default branch | The pushed commits |
| Push to another branch | Commits that are not in the default branch |

For any other event, set `base` and `head`.

## Security

Both files are read from the base commit, so people cannot add themselves to the list in their own pull request.

This action is not enough on its own:

- Anyone can write any name and email in a Git commit. Require signed commits to prove who made them.
- A pull request can change the workflow file. Review those changes before you merge.
