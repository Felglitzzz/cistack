// A stand-in for a local model server's /v1/responses, such as LM Studio's. Like it, it takes the tools it is
// sent and answers as a model would, over server-sent events. `answer(request)` gives the items of one
// response; every request received is kept in `requests`.

import { createServer } from "node:http";

export async function modelServer(t, answer = () => [message("ok")]) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end();
      const request = JSON.parse(body);
      requests.push(request);
      const output = answer(request);
      if (output.error) return res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify(output));
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (type, data) => res.write(`event: ${type}\r\ndata: ${JSON.stringify({ type, ...data })}\r\n\r\n`);
      send("response.created", { response: { id: "resp_1", output: [] } });
      for (const item of output) {
        send("response.output_item.added", { item });
        send("response.output_item.done", { item });
      }
      send("response.completed", { response: { id: "resp_1", output } });
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = () => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  });
  t.after(close);
  return { url: `http://127.0.0.1:${server.address().port}/v1`, requests, close };
}

export const message = (text) => ({ type: "message", role: "assistant", id: "msg_1", content: [{ type: "output_text", text }] });
export const call = (name, args, id = "call_1") => ({ type: "function_call", id: `fc_${id}`, call_id: id, name, arguments: JSON.stringify(args), status: "completed" });

// The data of each event in a response body.
export const events = (text) => text.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5)));
