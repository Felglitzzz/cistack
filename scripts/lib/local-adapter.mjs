// Sits between Codex and a local model server's Responses API, for the local Codex configuration (#156).
// LM Studio passes only plain `function` tools to its model: it drops the `namespace` tools Codex starts and
// steers helpers with, and the `custom` tool that is apply_patch. So those go to the server as plain functions,
// and the model's calls go back to Codex as the calls it knows, where cistack's write guard reads them. Every
// other kind of tool is dropped, as the server would drop it.

import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

// A function in a namespace is offered as <namespace>__<name>.
const flat = (namespace, name) => `${namespace}__${name}`;

// A custom tool takes free text under a grammar, which a plain function can't say: its description shows one.
const PATCH_HELP = `Create, change or delete files. \`input\` is the whole patch as one string, for example:
*** Begin Patch
*** Add File: notes.txt
+a line of the new file
*** Update File: app.js
@@
-the old line
+the new line
*** Delete File: old.txt
*** End Patch`;

const asFunction = (tool) => ({
  type: "function",
  name: tool.name,
  description: tool.name === "apply_patch" ? PATCH_HELP : tool.description,
  strict: false,
  parameters: { type: "object", properties: { input: { type: "string" } }, required: ["input"] },
});

// The request as the server can take it, and what it takes to read the answer back.
function outward(body) {
  const namespaced = new Map();
  const custom = new Set();
  const tools = body.tools?.flatMap((tool) => {
    if (tool.type === "function") return [tool];
    if (tool.type === "namespace") {
      return tool.tools.filter((inner) => inner.type === "function").map((inner) => {
        namespaced.set(flat(tool.name, inner.name), { namespace: tool.name, name: inner.name });
        return { ...inner, name: flat(tool.name, inner.name) };
      });
    }
    if (tool.type === "custom") {
      custom.add(tool.name);
      return [asFunction(tool)];
    }
    return [];
  });
  const input = !Array.isArray(body.input) ? body.input : body.input.map((item) => {
    if (item.type === "function_call" && item.namespace) {
      const { namespace, ...plain } = item;
      return { ...plain, name: flat(namespace, item.name) };
    }
    if (item.type === "custom_tool_call") {
      const { input: text, ...plain } = item;
      return { ...plain, type: "function_call", arguments: JSON.stringify({ input: text }) };
    }
    if (item.type === "custom_tool_call_output") return { ...item, type: "function_call_output" };
    return item;
  });

  // The text of a custom tool's call, from the function's arguments. A model that wrote the text itself is
  // taken at its word.
  const textOf = (args = "") => {
    try {
      return JSON.parse(args).input ?? args;
    } catch {
      return args;
    }
  };
  const back = (item) => {
    if (item?.type !== "function_call") return item;
    if (namespaced.has(item.name)) return { ...item, ...namespaced.get(item.name) };
    if (!custom.has(item.name)) return item;
    const { arguments: args, ...call } = item;
    return { ...call, type: "custom_tool_call", input: textOf(args) };
  };
  return { body: { ...body, ...(tools ? { tools } : {}), input }, back };
}

// One line of the server's event stream, with the calls in it read back.
function inward(line, back) {
  if (!line.startsWith("data:")) return line;
  let event;
  try {
    event = JSON.parse(line.slice(5));
  } catch {
    return line;
  }
  if (event.item) event.item = back(event.item);
  if (event.response?.output) event.response.output = event.response.output.map(back);
  return `data: ${JSON.stringify(event)}`;
}

function refuse(res, status, message) {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message } }));
}

function forward(url, sent, res) {
  const { body, back } = outward(sent);
  const target = new URL(`${url}/responses`);
  // node:http rather than fetch, which gives up after five minutes: a local model can take longer over a prompt.
  const upstream = (target.protocol === "https:" ? httpsRequest : httpRequest)(target, { method: "POST", headers: { "content-type": "application/json" } }, (answer) => {
    res.writeHead(answer.statusCode, { "content-type": answer.headers["content-type"] ?? "application/json" });
    if (!answer.headers["content-type"]?.startsWith("text/event-stream")) return answer.pipe(res);
    let rest = "";
    answer.setEncoding("utf8");
    answer.on("data", (chunk) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      for (const line of lines) res.write(`${inward(line.replace(/\r$/, ""), back)}\n`);
    });
    answer.on("end", () => res.end(rest ? inward(rest, back) : undefined));
    answer.on("error", () => res.destroy());
  });
  upstream.on("error", (error) => refuse(res, 502, `The local model server at ${url} doesn't answer: ${error.message}`));
  // Codex gave up on the turn, so the model needn't finish it.
  res.on("close", () => upstream.destroy());
  upstream.end(JSON.stringify(body));
}

// Starts the adapter in front of the model server at `url` (such as http://127.0.0.1:1234/v1), on a free port
// of this machine only. Resolves with {url, close}: the address Codex is given in its place.
export async function startLocalAdapter({ url }) {
  const server = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/responses") return refuse(res, 404, `cistack's adapter only answers /v1/responses, not ${req.url}.`);
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      try {
        forward(url, JSON.parse(text), res);
      } catch (error) {
        refuse(res, 400, `cistack's adapter can't read the request: ${error.message}`);
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}
