# RESERVE repository rules

## Propose and review changes

- Keep `main` stable and owner-approved. Track ideas and bugs in GitHub Issues. Redact examples and use synthetic data.
- Fetch the latest `origin/main` and start each change on a short-lived branch from that commit. Inspect the working tree first. Preserve unfinished and unrelated work and ask the owner when its status is unclear.
- Open a pull request to `main`. Describe scope, checks, risks, recovery steps and any pending device tests. Never push directly to main.
- Obtain explicit owner approval for the merge and deployment before merging. Even documentation commits can deploy. GitHub Pages publishes the repository root and the Pi polls main by commit about once per minute. Recheck live dependencies before changing release procedures.
- Keep databases, backups containing personal data, real financial records, exports, credentials, keys and secrets outside Git, including test fixtures and commit messages.

## Issue labels

Use only these five labels for issues and pull requests. Preserve existing classifications when reviewing older work.

| Label | Color | Description |
| --- | --- | --- |
| `bug` | `#C94C4C` | Something isn’t working correctly. |
| `enhancement` | `#5185BA` | Improve existing functionality. |
| `feature` | `#9B75BB` | Introduce new functionality. |
| `design` | `#BD8C49` | Visual appearance or user experience. |
| `maintenance` | `#6B7280` | Technical housekeeping and reliability. |

## Preserve history and recovery

- Verify the released commit on main and its VERSION. Create an annotated `vX.Y.Z` tag there, verify its remote target and publish a GitHub Release describing actual verification. Never move an existing release tag.
- Before merging, check for dependent pull requests and work beyond the reviewed tip. If a squash merge would lose valuable original commits, push and verify an annotated `archive/<original-branch>` tag at the reviewed tip before merging. Confirm the resulting content matches the approved change.
- Remove merged development branches only after preservation. Account for automatic head deletion at merge time. If work remains, preserve it on a separate branch first or defer merging.
- Protect `rollback/notification-expansion` and all recovery branches from deletion, rewriting and routine merges. Keep recovery work on standby. Require explicit owner approval and fresh compatibility checks before any recovery. Never overwrite newer financial records to roll back code.
