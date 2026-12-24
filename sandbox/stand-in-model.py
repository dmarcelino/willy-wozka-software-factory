"""Stands in for OpenAI's model inside a sandbox, for the real Codex. Usage: stand-in-model.py <port> <log>. Each request is a line in the log.

RUN{...}RUN in the first prompt makes it ask once for that command. Anything else is answered with a text.
"""
import http.server, json, re, sys

port, log = int(sys.argv[1]), sys.argv[2]


class Model(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def answer(self, status, kind, body):
        self.send_response(status)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        # No WebSocket, and a list of no models.
        self.answer(426 if self.headers.get("Upgrade") else 200, "application/json", b'{"models": []}')

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)))
        with open(log, "a") as file:
            file.write(json.dumps({"path": self.path, "authorization": self.headers.get("authorization"), "body": body}) + "\n")
        items = body.get("input") or []
        text = json.dumps(items)
        run = re.search(r"RUN\{(.*?)\}RUN", text)
        if run and not any("output" in str(item.get("type")) for item in items):
            command, names = json.loads('"%s"' % run.group(1)), [tool.get("name") or tool.get("type") for tool in body.get("tools", [])]
            call = {"id": "call-1", "call_id": "call-1"}
            if "exec_command" in names:
                item = {**call, "type": "function_call", "name": "exec_command", "arguments": json.dumps({"cmd": command})}
            elif "shell_command" in names:
                item = {**call, "type": "function_call", "name": "shell_command", "arguments": json.dumps({"command": command})}
            else:
                item = {**call, "type": "custom_tool_call", "name": "exec", "input": "text(await tools.exec_command({cmd: %s}))" % json.dumps(command)}
        else:
            item = {"type": "message", "role": "assistant", "id": "msg-1", "content": [{"type": "output_text", "text": "made-up answer"}]}
        usage = {"input_tokens": 1000, "input_tokens_details": {"cached_tokens": 400}, "output_tokens": 50, "output_tokens_details": {"reasoning_tokens": 10}, "total_tokens": 1050}
        events = [
            {"type": "response.created", "response": {"id": "resp-1"}},
            {"type": "response.output_item.done", "output_index": 0, "item": item},
            {"type": "response.completed", "response": {"id": "resp-1", "usage": usage}},
        ]
        self.answer(200, "text/event-stream", "".join("event: %s\ndata: %s\n\n" % (event["type"], json.dumps(event)) for event in events).encode())


http.server.ThreadingHTTPServer(("127.0.0.1", port), Model).serve_forever()
