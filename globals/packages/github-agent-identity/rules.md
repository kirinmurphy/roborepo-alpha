## GitHub Bot Token

When `git` or `gh` fails with "Authentication failed", "Invalid username or token", "Bad
credentials", or HTTP 401, the bot account's token has expired or been revoked. Stop retrying and
tell the user to run `roborepo git github setup` in their own terminal. Never run `gh auth login`
or ask for the token in chat.

A certificate error (`x509`, `tls: failed to verify certificate`, `OSStatus -26276`) is not a token
problem, even when `gh auth status` then calls the token invalid: rerun the command outside the
sandbox.
