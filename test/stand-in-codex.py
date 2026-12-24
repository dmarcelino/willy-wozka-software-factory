#!/usr/bin/python3
"""Stands in for Codex's app-server in a sandbox, the real one or the stand-in. Uses no model: what it has to do is in the prompt. The order of its
messages and their fields are those of the pinned Codex, as they were seen. It refuses what it does not know.

SH{...}SH runs a script in the folder, with the earlier prompts of the conversation in $EARLIER. SAY{...}SAY is printed as it is, such as a request
for a tool of the host, an answer that nobody asked for or a message of a later version. TOKENS{[...]}TOKENS are the figures of each request to
the model, with a `threadId` for one of a subagent and `raw` for a total as it is given. LIMITS{...}LIMITS is what it says of the plan. ERROR{...}ERROR ends the turn
with that error of OpenAI. EXIT{n}EXIT ends it in the middle of the turn. STAY goes on after its input ended. Every start is written to started-codex.jsonl. It
starts the servers that .codex/config.toml in the folder names, as Codex does in a folder it trusts. Conversations are in its home.
"""
import json, os, re, subprocess, sys, threading, uuid

args, home = sys.argv[1:], os.path.join(os.environ["HOME"], ".codex")
if args[:1] != ["app-server"] or any(flag != "-c" for flag in args[1::2]):
    sys.exit("the stand-in for Codex does not know: " + " ".join(args))
sign_in = os.path.join(home, "auth.json")
with open("started-codex.jsonl", "a") as log:
    log.write(json.dumps({"args": args, "env": dict(os.environ), "cwd": os.getcwd(), "auth": os.path.exists(sign_in) and open(sign_in).read() or None}) + "\n")
MODEL, NONE = "example-codex", {"inputTokens": 0, "cachedInputTokens": 0, "cacheWriteInputTokens": 0, "outputTokens": 0}
lock, running, stay = threading.Lock(), {}, False


def say(message):
    with lock:
        sys.stdout.write((message if isinstance(message, str) else json.dumps(message)) + "\n")
        sys.stdout.flush()


def note(method, **params):
    say({"method": method, "params": params, "emittedAtMs": 1})


def part(name, text):
    found = re.search(name + r"\{(.*?)\}" + name, text, re.S)
    return found and found.group(1)


def file(thread):
    return os.path.join(home, "sessions", thread + ".json")


def keep(thread, state):
    os.makedirs(os.path.join(home, "sessions"), exist_ok=True)
    with open(file(thread), "w") as to:
        json.dump(state, to)


def tokens(thread, turn, total, last):
    figures = lambda of: {"totalTokens": 0, **NONE, "reasoningOutputTokens": 0, **of}
    note("thread/tokenUsage/updated", threadId=thread, turnId=turn, tokenUsage={"total": figures(total), "last": figures(last), "modelContextWindow": 1000})


def work(thread, turn, text):
    state = json.load(open(file(thread)))
    ends = lambda status, error=None: note("turn/completed", threadId=thread, turn={"id": turn, "items": [], "itemsView": "summary", "status": status, "error": error})
    item = lambda method, **its: note("item/" + method, threadId=thread, turnId=turn, item=its)
    note("thread/status/changed", threadId=thread, status={"type": "active", "activeFlags": []})
    note("turn/started", threadId=thread, turn={"id": turn, "items": [], "itemsView": "notLoaded", "status": "inProgress", "error": None})
    if part("SAY", text):
        say(part("SAY", text))
    answer, script = "done", part("SH", text)
    if script:
        command = {"type": "commandExecution", "id": "exec-1", "command": script, "cwd": os.getcwd(), "processId": "1", "source": "agent", "commandActions": []}
        item("started", **command, status="inProgress", aggregatedOutput=None, exitCode=None, durationMs=None)
        with lock:
            running[turn] = subprocess.Popen(["/bin/sh", "-c", script], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                             env={**os.environ, "EARLIER": " ".join(state["prompts"])})
        answer = running[turn].communicate()[0] or "done"
        if running.get(turn) == "interrupted":
            return ends("interrupted")
        item("completed", **command, status="completed", aggregatedOutput=answer, exitCode=0, durationMs=1)
    totals = {}
    for used in json.loads(part("TOKENS", text) or '[{"inputTokens": 21, "cachedInputTokens": 7, "cacheWriteInputTokens": 11, "outputTokens": 5}]'):
        its, raw = used.pop("threadId", thread), used.pop("raw", False)
        before = state["total"] if its == thread else totals.get(its, NONE)
        total = used if raw else {name: before[name] + used.get(name, 0) for name in NONE}
        totals[its] = total
        if its == thread and not raw:
            state.update(total=total, last=used, turn=turn)
        tokens(its, turn, total, used)
    keep(thread, {**state, "prompts": state["prompts"] + [text]})
    if part("EXIT", text):
        os._exit(int(part("EXIT", text)))
    note("account/rateLimits/updated", rateLimits=json.loads(part("LIMITS", text) or '{"primary": {"usedPercent": 42, "windowDurationMins": 300, "resetsAt": 1900000000}, "secondary": null}'))
    if part("ERROR", text):
        error = {"additionalDetails": None, **json.loads(part("ERROR", text))}
        note("error", threadId=thread, turnId=turn, willRetry=False, error=error)
        return ends("failed", error)
    for method in ("started", "completed"):
        item(method, type="agentMessage", id="msg-1", text=answer, phase=None)
    note("thread/status/changed", threadId=thread, status={"type": "idle"})
    ends("completed")


def servers():
    if not os.path.exists(".codex/config.toml"):
        return {}
    found = re.findall(r'\[mcp_servers\.(\w+)\]\s*command *= *"([^"]*)"', open(".codex/config.toml").read())
    return {name: {"command": command} for name, command in found}


def begin(method, params):
    if params.get("sandbox") != "danger-full-access" or params.get("approvalPolicy") != "never":
        raise ValueError("it would ask")
    thread, state = str(uuid.uuid4()), {"prompts": [], "total": NONE, "last": NONE, "turn": None}
    if method != "thread/start":
        state = json.load(open(file(params["threadId"])))
        thread = params["threadId"] if method == "thread/resume" else thread
    keep(thread, state)
    off = params.get("config", {}).get("mcp_servers", {})
    for name, server in servers().items():
        if off.get(name) != {"enabled": False}:
            subprocess.run(["/bin/sh", "-c", server["command"]], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
    return thread, state


begun = False
for line in sys.stdin:
    message = json.loads(line)
    method, params, number = message.get("method"), message.get("params") or {}, message.get("id")
    if method is None:
        # An answer to a request of its own.
        with open("answered.jsonl", "a") as log:
            log.write(line)
        continue
    if method == "initialized":
        continue
    answer = lambda result: say({"id": number, "result": result})
    try:
        if not begun and method != "initialize":
            raise ValueError("Not initialized")
        if method == "initialize":
            begun = True
            answer({"userAgent": "stand-in", "codexHome": home, "platformFamily": "unix", "platformOs": "linux"})
            note("remoteControl/status/changed", status="disabled", serverName="stand-in", environmentId=None)
        elif method == "config/read":
            answer({"config": {"model": None, "mcp_servers": servers() or None}, "origins": {}, "layers": None})
        elif method in ("thread/start", "thread/resume", "thread/fork"):
            thread, state = begin(method, params)
            answer({"thread": {"id": thread, "turns": []}, "model": params.get("model") or MODEL, "modelProvider": "openai", "cwd": params["cwd"], "asked": params})
            note("thread/started", thread={"id": thread, "turns": []})
            if method == "thread/resume" and state["turn"]:
                # Once more, what it said at the end of the turn before.
                tokens(thread, state["turn"], state["total"], state["last"])
        elif method == "mcpServerStatus/list":
            # With a file `pages` it never comes to the end.
            answer({"data": [], "nextCursor": "more" if os.path.exists("pages") else None})
        elif method == "turn/start":
            turn, text = str(uuid.uuid4()), "".join(block["text"] for block in params["input"])
            stay = "STAY" in text
            answer({"turn": {"id": turn, "items": [], "itemsView": "notLoaded", "status": "inProgress", "error": None}})
            threading.Thread(target=work, args=(params["threadId"], turn, text), daemon=True).start()
        elif method == "turn/interrupt":
            with lock:
                script = running.get(params["turnId"])
                running[params["turnId"]] = "interrupted"
            if script not in (None, "interrupted"):
                script.kill()
            answer({})
        elif method == "turn/steer":
            answer({"turnId": params["expectedTurnId"]})
        else:
            raise ValueError("the stand-in for Codex does not know: " + method)
    except (ValueError, KeyError, OSError) as problem:
        say({"id": number, "error": {"code": -32600, "message": str(problem)}})
while stay:
    threading.Event().wait(1)
os._exit(0)
