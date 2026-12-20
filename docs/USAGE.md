# Using ReviewPilot

This guide is for people whose repositories ReviewPilot reviews. To run your own instance, see [Run locally](../README.md#run-locally) and [Deploy](../README.md#deploy) in the README.

- [1. Get started](#1-get-started)
- [2. Get a review](#2-get-a-review)
- [3. Read a review](#3-read-a-review)
- [4. Work with the comments](#4-work-with-the-comments)
- [5. Configure a repository](#5-configure-a-repository)
- [6. The dashboard](#6-the-dashboard)
- [7. Limits](#7-limits)
- [8. Troubleshooting](#8-troubleshooting)
- [9. Data and privacy](#9-data-and-privacy)

## 1. Get started

1. Open the dashboard and **sign in with GitHub**. Sign in before installing the app: an installation is linked to the account that is signed in.
2. Go to **Repositories → Add repositories** and install the ReviewPilot GitHub App on the repositories you want reviewed (all of them, or a selection).
3. Each repository's default branch is indexed in the background so reviews can use related code as context. The **Repositories** page shows the status. Reviews work before indexing finishes; they just run without context.

## 2. Get a review

ReviewPilot reviews a pull request when it is:

| Event | What happens |
|---|---|
| Opened or reopened | A review of the whole pull request |
| A new commit is pushed | A review of what changed since the last reviewed commit |
| Marked ready for review | A review (draft pull requests are skipped unless the instance enables drafts) |

A review usually takes under a minute. If you push again while a review is running, that review stops and the newest commit is reviewed instead.

**Review the same commit again:** a commit that was reviewed successfully is not reviewed twice. Push a new commit, for example `git commit --allow-empty -m "re-review" && git push`. A review that **failed** runs again when you reopen the pull request or push.

## 3. Read a review

Every review produces three things on the pull request:

**A check run named "ReviewPilot"** in the Checks tab and the merge box:

| Conclusion | Meaning |
|---|---|
| ❌ Failure | At least one **critical** issue is open |
| ⚪ Neutral | No critical issues, but **warnings** are open |
| ✅ Success | Only suggestions, or nothing found |
| ⏭️ Skipped | Reviews are turned off for this repository |

The conclusion counts every issue still open on the pull request, including issues from earlier pushes, not just the latest commit. To block merges on critical issues, add "ReviewPilot" as a required status check in your branch protection rules.

**Inline comments** on the lines that need attention. Each shows a severity and a category:

| Severity | Use |
|---|---|
| 🔴 Critical | Bugs, security holes or data loss that should block the merge |
| 🟡 Warning | Likely problems worth fixing before merging |
| 🔵 Suggestion | Improvements you can take or leave |

Categories: bug, security, performance, maintainability, style. Many comments include a suggested fix.

**A summary comment** that is updated in place, never re-posted:

- an overview of the change and a per-file walkthrough
- the open-issue counts and, on later pushes, "this push: N new issues, M resolved"
- **Other observations:** real findings that could not be attached to a changed line (for example, code outside the diff)
- the files that were not reviewed, and why

## 4. Work with the comments

- **Fix it and push.** When the flagged code is gone from the file, ReviewPilot resolves its thread on the next review.
- **Issue comes back?** The same thread is reopened, not duplicated.
- **File removed from the pull request?** Its comments are marked outdated.
- **Disagree?** Resolve the thread yourself. ReviewPilot won't post the same finding again on that pull request.
- Each comment ends with a hidden marker (`<!-- reviewpilot:fp:... -->`) that prevents duplicates. Leave it in place if you edit a comment.

**Full reviews vs incremental reviews.** After the first review, each push is reviewed incrementally. A full review happens again after a force-push or rebase, when the previously reviewed commit no longer exists, or when more than 300 files changed since the last review. The summary says which kind of review ran and why.

## 5. Configure a repository

Add a `.reviewpilot.yml` file to the root of the **default branch**. Settings are read from the pull request's base branch, so a pull request cannot change its own review rules. Every key is optional.

```yaml
enabled: true                 # false: no comments; the check run reports "skipped"

ignore:                       # extra paths to skip, on top of the built-in skips (section 7)
  - "docs/**"
  - "**/*.snap"
  - "migrations/**"

instructions: |               # guidance applied to every review of this repository
  We use Result types instead of throwing exceptions.
  Prefer early returns over nested conditionals.

path_instructions:            # guidance for matching files only
  - path: "src/api/**"
    instructions: "Every handler must validate its input with zod."
  - path: "**/*.test.ts"
    instructions: "Focus on missing edge cases, not style."

max_files: 50                 # review at most this many files per review (1–200)
```

Globs: `*` matches within one folder, `**` matches any depth. If the file is invalid (bad YAML, a wrong type or an unknown key), ReviewPilot uses the defaults and the summary says what was wrong.

Recipes:

- **Pause reviews:** `enabled: false`
- **Skip generated clients:** `ignore: ["src/generated/**"]`
- **Security focus for one area:** a `path_instructions` entry with the rules for that path

## 6. The dashboard

**Review history** lists your pull requests, newest first: status, open issues by severity, and how many commits were reviewed. Filter by repository; use *Load more* for older reviews.

**Review detail** (click a review):

- **Runs:** one entry per reviewed commit, marked full or incremental, with its result. Pick one to see its trace.
- **Trace:** every stage of the run (fetching, analyzing, publishing), live while a review is running, with timings. Click a stage for its details.
- **Summary:** the same summary as on GitHub.
- **Comments:** filter by Open, Resolved or Outdated, with links to each comment on GitHub.

**Repositories** shows each repository's indexing status:

| Status | Meaning |
|---|---|
| Indexed · N files | Ready. Reviews use related code from this repository as context |
| Indexing… / Queued | A sync is running or waiting |
| Waiting for API quota | The embedding quota ran out; indexing resumes on its own at the time shown |
| Failed | Hover for the reason, then use **Re-index** |
| Not indexed | Click **Re-index** to start |

**Re-index** syncs the default branch. Only files that changed since the last index are processed, so it is cheap to run again.

## 7. Limits

| Limit | Value |
|---|---|
| Files reviewed per review | 50 (or `max_files`) |
| Changed lines per file | 1,500; larger files are listed as skipped |
| Inline comments per review | 50, most severe first; the rest go to the summary |
| Skipped automatically | lockfiles, images and other binary assets, minified and generated code, vendored dependencies |
| Codebase context | the default branch only, once indexed |

## 8. Troubleshooting

| Symptom | What to check |
|---|---|
| No "ReviewPilot" check appears | Is the app installed on this repository? Is the pull request a draft? Did the commit already get a successful review? (push a new one) |
| Check stays "in progress" | A run that stops making progress (for example, a crashed worker) is marked failed within about 40 minutes. Push a new commit to retry sooner |
| Check failed with "could not complete the review" | Open the review in the dashboard: the trace shows the failing stage. Reopen the pull request to retry |
| A comment is on a slightly different line than expected | ReviewPilot snaps a comment to the line holding the quoted code when the model's line number is a few lines off. Findings it can't place go to "Other observations" |
| "Codebase context was skipped" in the summary | The repository isn't indexed yet, the lookup timed out, or the embedding quota is used up. The review itself is complete |
| My config isn't applied | It must be on the **default branch**, named `.reviewpilot.yml` or `.reviewpilot.yaml`. Check the summary for a config warning |

## 9. Data and privacy

- **Sent to the AI model (Google Gemini):** the pull request's title, description and diff, your repository instructions, and up to a few related snippets from the indexed default branch.
- **Stored by ReviewPilot:** review results (summaries, comments, their state), progress events, and for indexed repositories the code chunks used as context (in Postgres) with their embeddings (in Pinecone).
- **Removing the app** from a repository, or uninstalling it, deletes that repository's index and its stored data.
- ReviewPilot never pushes code. It only writes reviews, comments, check runs and thread resolutions.
