"""Runs inside a fresh, network-disabled VM. Only loopback and the job channel are used."""
import json, os, subprocess, sys, threading, time, urllib.request, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

job = json.load(open("job.json"))
lock = threading.Lock()


def relay(kind, body):
    # Serialize calls, including parallel MCP requests, so a write cannot race a taint.
    with lock:
        seq = uuid.uuid4().hex
        print(json.dumps(dict(seq=seq, kind=kind, body=body)), flush=True)
        path = seq + ".json"
        for _ in range(12000):
            try:
                with open(path) as f:
                    return json.load(f)
            except (FileNotFoundError, json.JSONDecodeError):
                time.sleep(.02)
        raise TimeoutError()


class Proxy(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        size = int(self.headers["Content-Length"])
        if size > 2_000_000:
            return self.send_error(413)
        body = json.loads(self.rfile.read(size))
        mime = "application/json"
        if self.path == "/mcp":
            answer = relay("mcp", dict(token=self.headers.get("Authorization"), rpc=body))
            if answer is None:
                self.send_response(202)
                self.end_headers()
                return
            output = json.dumps(answer)
        elif self.path == "/v1/chat/completions":
            answer = relay("model", body)
            calls = answer["toolCalls"]
            message = dict(role="assistant", content=answer["content"] or "")
            if calls:
                message["tool_calls"] = [dict(c, index=i) for i, c in enumerate(calls)]
            base = dict(id="chatcmpl-" + uuid.uuid4().hex, model=body["model"], created=int(time.time()))
            stop = "tool_calls" if calls else "stop"
            if body.get("stream"):
                mime = "text/event-stream"
                output = ""
                for delta, finish in [(message, None), ({}, stop)]:
                    chunk = dict(base, object="chat.completion.chunk",
                                 choices=[dict(index=0, delta=delta, finish_reason=finish)])
                    output += "data: " + json.dumps(chunk) + "\n\n"
                output += "data: [DONE]\n\n"
            else:
                output = json.dumps(dict(base, object="chat.completion",
                                         choices=[dict(index=0, message=message, finish_reason=stop)]))
        else:
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.end_headers()
        self.wfile.write(output.encode())


proxy = ThreadingHTTPServer(("127.0.0.1", 0), Proxy)
threading.Thread(target=proxy.serve_forever, daemon=True).start()
url = "http://127.0.0.1:" + str(proxy.server_port)
config = {
    "enabled_providers": ["centre"],
    "model": "centre/coach",
    "small_model": "centre/coach",
    "provider": {"centre": {"npm": "@ai-sdk/openai-compatible", "name": "Centre",
                            "options": {"baseURL": url + "/v1", "apiKey": "local"},
                            "models": {"coach": {"name": "Coach", "limit": {"context": 128000, "output": 8192}}}}},
    "permission": {"*": "deny", "school_*": "allow"},
    "agent": {"build": {"steps": 12}, "title": {"disable": True}, "summary": {"disable": True}},
    "snapshot": False, "share": "disabled", "autoupdate": False,
    "mcp": {"school": {"type": "remote", "url": url + "/mcp", "oauth": False,
                       "headers": {"Authorization": "Bearer " + job["token"]}, "timeout": 90000}},
}
env = dict(PATH=os.environ["PATH"], HOME=os.getcwd(), OPENCODE_CONFIG_CONTENT=json.dumps(config),
           OPENCODE_DISABLE_AUTOUPDATE="1", OPENCODE_DISABLE_MODELS_FETCH="1",
           OPENCODE_DISABLE_DEFAULT_PLUGINS="1", OPENCODE_DISABLE_LSP_DOWNLOAD="1")
server = subprocess.Popen(["opencode", "serve", "--hostname", "127.0.0.1", "--port", "4096"],
                          env=env, stdout=sys.stderr)


def api(path, data=None):
    req = urllib.request.Request("http://127.0.0.1:4096/" + path,
                                 data=None if data is None else json.dumps(data).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=2 if path == "global/health" else 235) as r:
        return json.load(r)


try:
    for _ in range(200):
        if server.poll() is not None:
            raise RuntimeError("OpenCode stopped")
        try:
            api("global/health")
            break
        except OSError:
            time.sleep(.1)
    session = api("session", {"title": "Coaching assistant"})
    result = api("session/" + session["id"] + "/message", {
        "parts": [{"type": "text", "text": job["prompt"]}], "agent": "build",
        "model": {"providerID": "centre", "modelID": "coach"}})
    if result["info"].get("error"):
        raise RuntimeError(result["info"]["error"]["name"])
    print(json.dumps(dict(kind="done", body="\n".join(
        p["text"] for p in result["parts"] if p["type"] == "text" and not p.get("synthetic")))), flush=True)
finally:
    server.terminate()
    server.wait(timeout=5)
