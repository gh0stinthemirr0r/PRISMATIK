"""Time-bounded GDELT collector. One governed Rust probe at a time.
Only the Rust application publishes data. Python owns launch, private operator
configuration and the retry clock. No account, browser or market credentials.
"""
import argparse
import contextlib
import datetime as dt
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import uuid

MODULE = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location("private_files", MODULE.with_name("connect_alpaca.py"))
private = importlib.util.module_from_spec(spec)
spec.loader.exec_module(private)
ROOT = Path.home() / ".prismatik" / "news"
DESK = private.BIN_DIR / ("context_desk.exe" if os.name == "nt" else "context_desk")
TOPICS = ("gdelt",) + tuple("gdelt-us-" + s for s in ("stocks","jobs","prices","energy","tech","trade","weather"))
SOURCES = TOPICS + tuple(s + "-tone" for s in TOPICS)
DAY = 86400
MAX_DELAY = 3600
OK = "ok"
ERRORS = ("timeout","network","upstream","busy","data","unavailable","denied","policy","credentials")
TERMINAL = ("policy","denied","credentials","storage","stopped","expired")
SECOND = 1000

def epoch():
    return time.time_ns() // 1_000_000

def stamp(t):
    return dt.datetime.fromtimestamp(t / SECOND, dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

def atomic(path, value):
    tmp = path.with_name(uuid.uuid4().hex + ".tmp")
    fd = private.windows_private_create(tmp) if os.name == "nt" else os.open(tmp,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
    with os.fdopen(fd, "wb") as out:
        out.write(json.dumps(value,allow_nan=False).encode("ascii"))
        out.flush()
        os.fsync(out.fileno())
    os.replace(tmp, path)

@contextlib.contextmanager
def exclusive(root):
    # An OS lock is released automatically on process death.
    with (root / "collector.lock").open("a+b") as handle:
        handle.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise RuntimeError("Another collector owns this archive.") from None
        yield

def configure(root, start, previous):
    if previous and previous["until"] > start:
        raise RuntimeError("A grant is still active. Use --resume without extending its expiry.")
    until = start + DAY*SECOND
    directory = root / str(start)
    private.private_directory(directory)
    grant = dict(version=1,validFrom=start,validUntil=until,sources=list(SOURCES),
                 retention="aggregates_only",redistribution="prohibited")
    atomic(directory/"grant.json",grant)
    for source in SOURCES:
        policy = dict(sourceId=source,version=1,acquisition="api",retention="metadata_only",
          redistribution="prohibited",termsOwner="Local operator",
          reviewReference="Operator reviewed GDELT DOC aggregate collection for 24h. Separate aggregate grant.",
          reviewedAt=stamp(start),validFrom=stamp(start),validUntil=stamp(until))
        atomic(directory/(source+".json"),policy)
    return dict(start=start,until=until,attempts=0,successes=0,failures=0,source=SOURCES[0],
                last=0,next=max(start,previous["next"] if previous else 0),status="waiting",heartbeat=start)

def delay(error, consecutive, retry_after=0):
    if error == OK:
        return 70
    floor = 300 if error=="busy" else 180 if error=="data" else 120
    backoff = min(MAX_DELAY, floor * 2**min(6,max(0,consecutive-1)))
    return max(backoff, retry_after if type(retry_after) is int and retry_after>=0 else 0)

def diagnose(path, now):
    """Inspect only the scheduler heartbeat. Never open grants or probe a source."""
    if path.is_symlink() or path.parent.is_symlink():
        raise ValueError()
    if not path.exists():
        return {"phase": "unconfigured"}
    if not path.is_file():
        raise ValueError()
    with path.open("rb") as stream:
        raw = stream.read(4097)
    # Mirror the bridge's ten scalar fields. Reject duplicate keys and
    # arbitrary text rather than reflecting private status-file contents.
    if len(raw) > 4096 or raw.count(b":") != 10:
        raise ValueError()
    state = json.loads(raw)
    numbers = ("start", "until", "attempts", "successes", "failures", "last", "next", "heartbeat")
    if (not isinstance(state, dict) or set(state) != {*numbers, "source", "status"}
            or any(type(state[k]) is not int or not 0 <= state[k] < 253402300799000 for k in numbers)
            or state["source"] not in SOURCES
            or state["status"] not in (*TERMINAL, *ERRORS, OK, "waiting", "requesting")):
        raise ValueError()
    start, until, attempts, successes, failures, last, earliest, heartbeat = (state[k] for k in numbers)
    if (not start or until - start != DAY * SECOND or not start <= heartbeat <= now
            or successes + failures > attempts or earliest < max(start, last)
            or (not start <= last <= heartbeat if attempts else last != 0)):
        raise ValueError()
    result = state["status"]
    terminal = result in TERMINAL
    # Expiry or a stale heartbeat does not cancel a provider's cooldown.
    reserved = max(earliest, 0 if terminal else until)
    age = now - heartbeat
    if terminal or now + 35 * SECOND >= until:
        phase = result if terminal else "expired"
    elif age >= 65 * SECOND:
        phase = "heartbeat_stale"
    elif result == "requesting":
        phase = "requesting"
    elif earliest + 35 * SECOND >= until:
        phase = "no_time_left_for_retry"
    elif result == "busy":
        phase = "rate_limited"
    elif result in ERRORS:
        phase = "retry_wait"
    else:
        phase = "scheduled"
    scheduled = phase in ("rate_limited", "retry_wait", "scheduled")
    return {
        "phase": phase, "status": result, "attempts": attempts, "successes": successes,
        "consecutiveFailures": failures, "heartbeatAgeSeconds": age // SECOND,
        "lastSource": state["source"] if attempts else None,
        "nextSource": SOURCES[attempts % len(SOURCES)] if scheduled else None,
        "waitSeconds": max(0, (earliest - now + SECOND - 1) // SECOND) if scheduled else None,
        "nextEligibleAt": stamp(max(earliest, now)) if scheduled else None,
        "grantEndsAt": stamp(until),
        "directChecksReservedUntil": stamp(reserved) if reserved > now else None,
    }

def request(root, start, source):
    if os.getenv("PRISMATIK_OFFLINE","0") != "0" or source not in SOURCES:
        return "denied",0
    policy = root/str(start)
    env = {"SystemRoot":os.getenv("SystemRoot",""),"PRISMATIK_MARKET_STORE":str(root/"evidence"),
           "PRISMATIK_NEWS_STORE":str(root/"batches"),"PRISMATIK_NEWS_GRANT":str(policy/"grant.json"),
           "PRISMATIK_"+source.upper().replace("-","_")+"_POLICY":str(policy/(source+".json"))}
    try:
        result = subprocess.run([str(DESK)],env=env,capture_output=True,timeout=35,
            input=(json.dumps({"provider":source})+"\n").encode("ascii"),check=True)
        data = json.loads(result.stdout)
        if "error" in data:
            return (data["error"] if data["error"] in ERRORS else "unavailable",data.get("retryAfter",0))
        if data.get("provider")==source and len(data.get("hash",""))==64 and data.get("observedAt",0)>=start:
            return OK,0
        return "data",0
    except subprocess.TimeoutExpired:
        return "timeout",0
    except (ValueError,TypeError,AttributeError,OSError,subprocess.CalledProcessError):
        return "unavailable",0

def step(state, root, probe=request, clock=epoch, publish=atomic):
    now=clock()
    status=root/"status.json"
    if now<state["start"] or now<state["heartbeat"]:
        state["status"]="policy"
    elif now+35*SECOND>=state["until"]:
        state["status"]="expired"
    elif (root/("stop-"+str(state["start"]))).exists():
        state["status"]="stopped"
    elif now>=state["next"]:
        # Reserve a conservative retry interval before opening the network.
        source=SOURCES[state["attempts"] % len(SOURCES)]
        state.update(status="requesting",source=source,attempts=state["attempts"]+1,
                     last=now,next=now+300*SECOND,heartbeat=now)
        publish(status,state)
        outcome,wait=probe(root,state["start"],source)
        done=clock()
        state.update(status=outcome,failures=0 if outcome==OK else state["failures"]+1,
                     successes=state["successes"]+int(outcome==OK))
        state["next"]=max(now,done)+delay(outcome,state["failures"],wait)*SECOND
    state["heartbeat"]=clock()
    publish(status,state)
    return state["status"] not in TERMINAL

def run(mode,root=ROOT):
    status=root/"status.json"
    if mode=="diagnose":
        print(json.dumps(diagnose(status, epoch()), indent=2))
        return
    if mode=="status":
        print(status.read_text(encoding="ascii") if status.is_file() else "No news collection configured.")
        return
    if mode=="stop":
        start=int(json.loads(status.read_bytes())["start"])
        (root/("stop-"+str(start))).touch()
        print("Stop requested. A request already in flight can finish.")
        return
    if os.getenv("PRISMATIK_OFFLINE","0")!="0" or not DESK.is_file():
        raise RuntimeError("Offline mode or missing context_desk binary.")
    for directory in (root.parent,root,root/"evidence",root/"batches"):
        private.private_directory(directory)
    with exclusive(root):
        state=json.loads(status.read_bytes()) if status.exists() else None
        if mode=="start":
            state=configure(root,epoch(),state)
            atomic(status,state)
        elif (not state or state["until"]-state["start"]!=DAY*SECOND or state["status"] in TERMINAL
              or epoch()>=state["until"]):
            raise RuntimeError("No resumable grant.")
        # Never extend a running session when the wall clock moves backwards.
        end=time.monotonic()+max(0,(state["until"]-epoch())/SECOND)
        try:
            while time.monotonic()<end:
                if not step(state,root):
                    return
                time.sleep(max(1,min(15,(state["next"]-epoch())/SECOND)))
            state["status"]="expired"
        except KeyboardInterrupt:
            state["status"]="stopped"
        atomic(status,state)

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--approve-24h",action="store_const",const="start",dest="mode",
        help="Confirm rights to fetch and retain local aggregate GDELT volume and tone for eight topics for 24 hours.")
    group.add_argument("--diagnose",action="store_const",const="diagnose",dest="mode",
        help="Inspect the local heartbeat, provider backoff and next eligible attempt without sending a request.")
    for flag in ("resume","stop","status"):
        group.add_argument("--"+flag,action="store_const",dest="mode",const=flag)
    try:
        run(parser.parse_args().mode)
    except (ValueError,KeyError,TypeError,OSError,RuntimeError,private.SessionError) as error:
        print(str(error) if isinstance(error,(RuntimeError,private.SessionError)) else "Private news configuration unavailable.", file=sys.stderr)
        sys.exit(1)
