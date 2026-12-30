// What the local configuration (#156) adds to the native Codex the supervisor starts: cistack's adapter in front
// of the local model server, a model provider that points at it, and what Codex must be told about the model.
// It is all on the command line of this one start, so the owner's Codex config stays as it is.

import { cistackPath, writeCistack } from "./project.mjs";
import { startLocalAdapter } from "./local-adapter.mjs";

const PROVIDER = "cistack-local";
const CATALOG = "codex-local-models.json";

// Codex knows nothing about a local model: it would offer it no apply_patch, the one edit cistack's write
// guard reads, and would refuse its name when the coordinator gives it to a helper. This list, of the one
// model, says both. A helper's instructions are its role's; these are Codex's own, short for a small context.
const catalog = ({ model, context }) => ({
  models: [{
    slug: model,
    display_name: model,
    description: "A model served on this machine",
    base_instructions: "You are a coding agent running in the Codex CLI. You work in the user's folder with the tools you are given: exec_command reads files and runs commands, and apply_patch creates and edits them. Call the tools rather than describing what you would do, and keep going until the task is done. Keep your reports short.",
    apply_patch_tool_type: "freeform",
    shell_type: "unified_exec",
    multi_agent_version: "v1",
    context_window: context,
    input_modalities: ["text"],
    supported_reasoning_levels: [],
    supports_reasoning_summaries: false,
    support_verbosity: false,
    supports_parallel_tool_calls: false,
    experimental_supported_tools: [],
    truncation_policy: { mode: "tokens", limit: 10000 },
    visibility: "list",
    supported_in_api: true,
    priority: 1,
  }],
});

// Resolves with {args, close}: Codex's arguments, and what ends the adapter.
export async function startLocalCodex(local) {
  writeCistack(CATALOG, catalog(local));
  const adapter = await startLocalAdapter({ url: local.url });
  const provider = `model_providers.${PROVIDER}`;
  const overrides = {
    model_provider: JSON.stringify(PROVIDER),
    [`${provider}.name`]: JSON.stringify("Local model server"),
    [`${provider}.base_url`]: JSON.stringify(adapter.url),
    [`${provider}.wire_api`]: JSON.stringify("responses"),
    // A local model can be silent for minutes while it reads a long prompt: Codex gives up after five.
    [`${provider}.stream_idle_timeout_ms`]: 1_800_000,
    model_catalog_json: JSON.stringify(cistackPath(CATALOG)),
    model_context_window: local.context,
    // The owner's own config can ask for an effort the local server refuses, such as "max".
    model_reasoning_effort: JSON.stringify("medium"),
    // Neither means anything to the local server, and each spends context.
    web_search: JSON.stringify("disabled"),
    "features.goals": false,
  };
  return { args: Object.entries(overrides).flatMap(([key, value]) => ["-c", `${key}=${value}`]), close: adapter.close };
}
