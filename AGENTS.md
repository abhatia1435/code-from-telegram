# Project writing rules

- Never use an em dash (Unicode U+2014) in prose, UI messages, commit messages or release titles. Use a full stop, comma, colon or parentheses.
- Explain what the product helps someone do before listing providers, commands or implementation details.
- Use plain language, concrete examples and short paragraphs. Avoid hype and unsupported claims.
- Revise the README as a whole when features change. Do not append release notes to its end.
- Keep advanced instructions inside the README's expandable sections. Keep essential setup requirements visible.
- Keep credentials, real user details and private deployment settings out of public changes and images.

# Updating this running bot

- Finish the active task and deliver its final reply before triggering a deployment of the bot executing that task. Use an idle-queue handoff and a durable startup confirmation. Do not restart the worker while it is waiting to confirm its own deployment.
