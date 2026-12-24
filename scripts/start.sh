#!/bin/sh
# Starts the cistack coordinator so you can step away from the machine. Run it inside
# the target project: sh start.sh [--engine claude|codex] [extra claude flags]
#   --engine                the engine to run on (ADR 0009); without it, the one that ran last, and Claude when
#                           none has. On Codex there are no other flags: they are Claude's.
#   --remote-control        answer permission prompts and questions in the Claude app
#   --permission-mode auto  ask far less often (extra flags can override it)
#   caffeinate -i           on macOS, no idle sleep (a closed lid still sleeps)
#   supervisor.mjs          runs the coordinator, so it can restart itself when idle (ADR 0004), and switches
#                           engines at a usage limit (ADR 0009). On Codex it starts the native interactive CLI
set -eu

# Run from a cistack checkout, load that checkout rather than an installed copy.
plugin=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$(git rev-parse --show-toplevel)"

# The engine: --engine, wherever it is among the flags (it is not passed on), else the one that ran last, which the
# supervisor keeps in .cistack/engine.json. This reads the file directly: a copy of this script may have no cistack
# checkout beside it.
engine=""
given=""
n=$#
while [ "$n" -gt 0 ]; do
  arg=$1
  shift
  n=$((n - 1))
  case "$arg" in
    --engine)
      if [ "$n" -eq 0 ]; then
        echo "--engine needs claude or codex." >&2
        exit 1
      fi
      engine=$1
      given=1
      shift
      n=$((n - 1)) ;;
    --engine=*)
      engine=${arg#--engine=}
      given=1 ;;
    *) set -- "$@" "$arg" ;;
  esac
done
if [ -z "$given" ]; then
  engine=claude
  if [ -f .cistack/engine.json ]; then
    last=$(sed -n 's/.*"engine" *: *"\([^"]*\)".*/\1/p' .cistack/engine.json | head -n 1)
    case "$last" in
      "") ;;
      claude | codex) engine=$last ;;
      *)
        echo ".cistack/engine.json names the engine \"$last\". Give --engine claude or --engine codex." >&2
        exit 1 ;;
    esac
  fi
fi
case "$engine" in
  claude | codex) ;;
  *)
    echo "--engine takes claude or codex, not \"$engine\"." >&2
    exit 1 ;;
esac
if [ "$engine" = codex ] && [ "$#" -gt 0 ]; then
  echo "--engine codex takes no other flags, and got $1: the rest are Claude's." >&2
  exit 1
fi

# The project's own Discord bot (docs/adr/0006). Its token and access list are in
# .cistack/discord/, which the Discord plugin reads when DISCORD_STATE_DIR points there.
# A project that has Discord set up but no project bot gets no Discord: falling back to the
# machine-wide bot would log in with another project's token and hear its channels.
# --channels takes a list, so it goes last. /cistack:wake-up has to come first.
# Only Claude takes --channels: on Codex the supervisor is connected as the bot. The Claude arguments are built on
# either engine, because a switch to Claude starts it with them.
unset DISCORD_STATE_DIR DISCORD_BOT_TOKEN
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
# settings file directly: a copy of this script may have no cistack checkout beside it. Claude's models are
# under "models", and Codex's coordinator model, under "codexModels", is no Claude model.
if [ -f .cistack/settings.json ]; then
  model=$(tr -d '\r\n' < .cistack/settings.json | sed -n 's/.*"models" *: *{\([^}]*\)}.*/\1/p' | sed -n 's/.*"coordinator" *: *"\([^"]*\)".*/\1/p' | head -n 1)
  case "$model" in
    "") ;;
    opus | sonnet | haiku | fable) set -- --model "$model" "$@" ;;
    *) echo "The coordinator's model in .cistack/settings.json is \"$model\". Use opus, sonnet, haiku or fable." >&2; exit 1 ;;
  esac
fi
set -- /cistack:wake-up --agent cistack:coordinator --remote-control --permission-mode auto "$@"

# The supervisor (scripts/supervisor.mjs). On Claude it runs the coordinator in a loop: when the coordinator leaves a
# restart request in .cistack/ and ends, it starts a new session with wake-up (ADR 0004). On Codex it holds the
# native interactive CLI. From a cistack checkout it is beside this script. A copy in .cistack/
# has no checkout beside it, so it is the installed plugin's. Without node (cistack's scripts need it anyway) or
# without the plugin installed, a Claude coordinator runs on its own, as before, and never restarts itself;
# Codex can't run without it.
supervisor=""
if command -v node >/dev/null 2>&1; then
  if [ -f "$plugin/scripts/supervisor.mjs" ] && grep -q '"name": *"cistack"' "$plugin/.claude-plugin/plugin.json" 2>/dev/null; then
    supervisor="$plugin/scripts/supervisor.mjs"
  else
    installed=$(claude plugin list --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const p=JSON.parse(s).find(x=>x.id==="cistack@cistack"&&x.enabled!==false);if(p)console.log(p.installPath)}catch{}})' 2>/dev/null) || installed=""
    if [ -n "$installed" ] && [ -f "$installed/scripts/supervisor.mjs" ]; then
      supervisor="$installed/scripts/supervisor.mjs"
    elif [ "$engine" = claude ]; then
      echo "The cistack plugin isn't installed, so the coordinator starts without automatic restarts. Install it (/plugin install cistack --marketplace Felglitzzz/cistack) and run this again." >&2
    fi
  fi
fi
if [ "$engine" = codex ]; then
  if [ -z "$supervisor" ]; then
    echo "Codex needs the supervisor: node, and the cistack plugin installed (/plugin install cistack --marketplace Felglitzzz/cistack) or this script run from a cistack checkout." >&2
    exit 1
  fi
  set -- node "$supervisor" codex "$@"
elif [ -n "$supervisor" ]; then
  set -- node "$supervisor" claude "$@"
else
  set -- claude "$@"
fi

if command -v caffeinate >/dev/null 2>&1; then
  set -- caffeinate -i "$@"
fi
exec "$@"
