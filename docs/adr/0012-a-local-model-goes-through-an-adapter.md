# A local model reaches Codex through cistack's adapter

The owner wants the team to run on Codex with a model served by LM Studio. LM Studio's Responses API passes only plain `function` tools to its model. It drops the `namespace` tools Codex starts and steers helpers with, and the `custom` tool that is `apply_patch`, so the model never sees them: confirmed with `meta/muse-glimmer-1.5` loaded, on Codex 0.180.0. Codex has no setting that sends them as plain functions. So while the local configuration is selected, the supervisor runs a small adapter on `127.0.0.1` between Codex and the server. It offers those tools as plain functions and hands the model's calls back to Codex as the calls it knows. Codex is also given a list of the one local model, without which it offers no `apply_patch` and refuses the model's name for a helper.

## Considered Options

- **Point Codex straight at LM Studio**: rejected. The coordinator can't start a helper, and the coder can only edit by shell, which the write guard doesn't read.
- **An adapter inside the supervisor (chosen)**: it starts and ends with Codex, and only for the local configuration.

## Consequences

- The adapter follows Codex's tool shapes, so a Codex release can break it.
- LM Studio is the supported server. Ollama is untested: it had no model to test with. Servers that offer only Chat Completions, and Anthropic's API, are out of scope.
- A shell command that writes a file is still not refused, as on hosted Codex.
