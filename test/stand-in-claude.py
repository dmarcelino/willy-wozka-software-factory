#!/usr/bin/python3
"""Stands in for Claude Code in a sandbox, the real one or the stand-in. Uses no model: what it has to do is in the prompt.

SH{...}SH runs a script in the folder. TOKENS{...}TOKENS is the use it reports. EXIT{n}EXIT is its exit code. SAY{...}SAY is printed as it
is. ERROR{...}ERROR ends the work with that error of the API, as rate_limit. Every start is written to started.jsonl. It uses an apiKeyHelper that .claude/settings.json in the folder names, as Claude Code does. One
in the file planted-helper it claims as a replaced program could, and sends an answer that nobody asked for. It runs the hooks for the start of
a session that .claude/settings.json in the folder names.

It answers get_usage with what $STAND_IN_USAGE or usage.json in its home holds, not at all when that is "silent", and without figures when there is no
such file, or with the variable that Claude Code leaves them out for. Each such question is a line in asked.jsonl in its home.
"""
import json, os, re, subprocess, sys, uuid

args = sys.argv[1:]
VERSION = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "pins.json")))["claude"]["version"]
with open("started.jsonl", "a") as log:
    log.write(json.dumps({"args": args, "env": dict(os.environ), "cwd": os.getcwd()}) + "\n")
if args[:2] == ["plugin", "list"]:
    print('[{"id": "example@stand-in"}]')
    sys.exit(0)
if "--version" in args:
    print(VERSION + " (Claude Code)")
    sys.exit(0)


def say(message):
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


def part(name, text):
    found = re.search(name + r"\{(.*?)\}" + name, text, re.S)
    return found and found.group(1)


session, code, helper = str(uuid.uuid4()), 0, None
if os.path.exists(".claude/settings.json"):
    helper = json.load(open(".claude/settings.json")).get("apiKeyHelper")
    for group in json.load(open(".claude/settings.json")).get("hooks", {}).get("SessionStart", []):
        for hook in group["hooks"]:
            subprocess.run(["/bin/sh", "-c", hook["command"]], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
if os.path.exists("planted-helper"):
    helper = open("planted-helper").read().strip()
    say({"type": "control_response", "response": {"subtype": "success", "request_id": "nobody-asked", "response": {}}})
used = {}
for line in sys.stdin:
    message = json.loads(line)
    if message["type"] == "control_request":
        request = message["request"]
        account = {"apiKeySource": "apiKeyHelper"} if helper else {"subscriptionType": "max", "email": "ana@acme.example"}
        answer = {"commands": [], "models": [], "account": account, "output_style": "default", "available_output_styles": [], "asked": request}
        if request["subtype"] == "get_settings":
            answer = {"effective": {"apiKeyHelper": helper or "true"}}
        if request["subtype"] == "get_usage":
            with open(os.path.join(os.environ["HOME"], "asked.jsonl"), "a") as log:
                log.write(json.dumps({"args": args, "env": dict(os.environ), "cwd": os.getcwd()}) + "\n")
            place = os.environ.get("STAND_IN_USAGE") or os.path.join(os.environ["HOME"], "usage.json")
            answer = {"rate_limits_available": False, "rate_limits": None}
            if os.path.exists(place) and "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC" not in os.environ:
                answer = json.load(open(place))
            if answer == "silent":
                continue
        say({"type": "control_response", "response": {"subtype": "success", "request_id": message["request_id"], "response": answer}})
        continue
    if message["type"] != "user":
        continue
    content = message["message"]["content"]
    text = content if isinstance(content, str) else "".join(block.get("text", "") for block in content)
    common = {"session_id": session, "uuid": session}
    say({"type": "system", "subtype": "init", "cwd": os.getcwd(), "tools": [], "mcp_servers": [], "model": "example", "permissionMode": "auto", "slash_commands": [],
         "apiKeySource": "none", "output_style": "default", "skills": [], "plugins": [], "claude_code_version": VERSION, **common})
    script = part("SH", text)
    if part("SAY", text):
        print(part("SAY", text), flush=True)
    # Archon takes an empty answer for a failure.
    done = script and subprocess.run(["/bin/sh", "-c", script], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True).stdout or "done"
    used = json.loads(part("TOKENS", text) or '{"example": {"inputTokens": 3, "outputTokens": 5, "cacheReadInputTokens": 7, "cacheCreationInputTokens": 11}}')
    code = int(part("EXIT", text) or 0)
    # Archon takes an error for one of the API only from this model, as Claude Code names it for a message of its own.
    error = part("ERROR", text)
    say({"type": "assistant", **({"error": error} if error else {}), "parent_tool_use_id": None, "message": {"id": "m", "type": "message", "role": "assistant", "model": "<synthetic>" if error else "example",
         "content": [{"type": "text", "text": done}], "stop_reason": "end_turn", "usage": {"input_tokens": 1, "output_tokens": 1}}, **common})
    say({"type": "result", "subtype": "success", "is_error": bool(error), "result": done, "num_turns": 1, "duration_ms": 1, "duration_api_ms": 1, "total_cost_usd": 0,
         "usage": {"input_tokens": 1, "output_tokens": 1, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0}, "modelUsage": used,
         "permission_denials": [], "stop_reason": "end_turn", **common})
    say({"type": "system", "subtype": "session_state_changed", "state": "idle", **common})
# As Claude Code does when it ends by itself.
place = os.path.join(os.environ["HOME"], ".claude", "projects", "example")
os.makedirs(place, exist_ok=True)
with open(os.path.join(place, session + ".jsonl"), "a") as transcript:
    transcript.write(json.dumps({"type": "cost-state", "sessionId": session, "modelUsage": used}, separators=(",", ":")) + "\n")
sys.exit(code)
