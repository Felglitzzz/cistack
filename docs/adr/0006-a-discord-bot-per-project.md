# A Discord bot per project

Each target project has its own Discord bot, the project bot. Its token and access list are kept in the project's gitignored `.cistack/discord/`, and `start.sh` starts the coordinator with them, so two coordinators on one machine never hear each other's channels. This refines ADR 0002: the coordinator is still the bot and the other roles still post through webhooks, but the bot is the project's, not the plugin's single machine-wide one. A project with Discord set up but no project bot gets no Discord until onboarding gives it one. Falling back to the machine-wide bot would log in with another project's token and receive its messages.

## Considered Options

- **One bot, each coordinator filtering by its own channel**: rejected. Every message still reaches every session, and one mistake in a filter leaks another project's messages. The coordinator still ignores other channels, but only as a second guard.
- **A server per project with one shared bot**: rejected. A bot hears every server it has been added to, so separate servers don't isolate anything on their own. A server per project stays possible later with project bots; only the channel id changes.

## Consequences

- Every new project needs its own bot application, set up in onboarding section E.
- The Discord plugin's `/discord:configure` and `/discord:access` skills always edit the machine-wide files, so a project bot's access list is edited in `.cistack/discord/access.json` instead.
