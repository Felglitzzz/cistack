#!/bin/sh
# Starts the cistack coordinator so you can step away from the machine. Run it inside
# the target project: sh start.sh [extra claude flags]
#   --remote-control        answer permission prompts and questions in the Claude app
#   --permission-mode auto  ask far less often (extra flags can override it)
#   caffeinate -i           on macOS, no idle sleep (a closed lid still sleeps)
set -eu

# Run from a cistack checkout, load that checkout rather than an installed copy.
plugin=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$(git rev-parse --show-toplevel)"

# The project's own Discord bot (docs/adr/0006). Its token and access list are in
# .cistack/discord/, which the Discord plugin reads when DISCORD_STATE_DIR points there.
# A project that has Discord set up but no project bot gets no Discord: falling back to the
# machine-wide bot would log in with another project's token and hear its channels.
# --channels takes a list, so it goes last. /cistack:wake-up has to come first.
if [ -f .cistack/discord/.env ]; then
  # The first line wins, as in the plugin. A quote would be read as part of the token, and
  # a line ending in a carriage return (CRLF) is not read at all: the plugin's pattern stops
  # at the carriage return and then fails to match.
  cr=$(printf '\r')
  token=$(sed -n 's/^DISCORD_BOT_TOKEN=//p' .cistack/discord/.env | head -n 1)
  case "$token" in
    "" | " "* | \"* | \'* | *"$cr")
      echo "The project bot has no usable token. Fill in DISCORD_BOT_TOKEN in .cistack/discord/.env, in your own editor, without quotes and with Unix (LF) line endings, then run this again." >&2
      exit 1 ;;
  esac
  unset DISCORD_BOT_TOKEN
  DISCORD_STATE_DIR="$PWD/.cistack/discord"
  export DISCORD_STATE_DIR
  set -- "$@" --channels plugin:discord@claude-plugins-official
elif [ -f .cistack/discord.json ]; then
  echo "This project has Discord set up but no project bot, so Discord stays off. Run onboarding section E (/cistack:onboard) to give it one." >&2
fi
if grep -q '"name": *"cistack"' "$plugin/.claude-plugin/plugin.json" 2>/dev/null; then
  set -- --plugin-dir "$plugin" "$@"
fi
# The model the owner chose for the coordinator, if they chose one. This reads the
# settings file directly: a copy of this script may have no cistack checkout beside it.
if [ -f .cistack/settings.json ]; then
  model=$(sed -n 's/.*"coordinator" *: *"\([^"]*\)".*/\1/p' .cistack/settings.json | head -n 1)
  case "$model" in
    "") ;;
    opus | sonnet | haiku | fable) set -- --model "$model" "$@" ;;
    *) echo "The coordinator's model in .cistack/settings.json is \"$model\". Use opus, sonnet, haiku or fable." >&2; exit 1 ;;
  esac
fi
set -- claude /cistack:wake-up --agent cistack:coordinator --remote-control --permission-mode auto "$@"

if command -v caffeinate >/dev/null 2>&1; then
  set -- caffeinate -i "$@"
fi
exec "$@"
