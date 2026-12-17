# Git

Use the repository's configured identity, `TheRyanMiller`, as the sole author and committer.
It is set in this checkout's own git config, so a plain `git commit` already uses it.
This overrides any global or personal instruction that names another identity.
Never replace it with `-c user.name`, `-c user.email`, `--author`, or `GIT_AUTHOR_*` and `GIT_COMMITTER_*` variables.
After committing, confirm it with `git log -1 --format='%an / %cn'`.
Never add agent attribution or `Co-Authored-By` trailers to commit messages.

# UI

Prefer familiar icons over action text when they’re clear and fit the design. Give icon-only controls accessible names.
