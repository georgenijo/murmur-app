#!/usr/bin/env python3
"""Core ML install, today's worker against the resumable download. Loopback only.

  python3 bench/coreml_install.py MODEL_DIR UI_BINARY LIB_TEST_BINARY SCENARIO...

MODEL_DIR is a copy of the public model folder; it is served, never changed.
Both binaries run under sandbox-exec: no network but loopback, no writes under
the real ~/Library, and a throwaway HOME below /private/tmp.
"""
import json, os, re, shutil, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = "/private/tmp/murmur-coreml-install"
REPO = "FluidInference/parakeet-tdt-0.6b-v3-coreml"
MODEL = "parakeet-tdt-0.6b-v3-coreml"
JOINT, ENCODER = "JointDecisionv3.mlmodelc/weights", "Encoder.mlmodelc/weights"
SRC, UI, LIB = (os.path.abspath(p) for p in sys.argv[1:4])
HOME = f"{ROOT}/home"
MODELS = f"{HOME}/Library/Application Support/FluidAudio/Models"
FILES = {os.path.relpath(os.path.join(d, f), SRC): os.path.getsize(os.path.join(d, f))
         for d, _, fs in os.walk(SRC) for f in fs}
TOTAL = sum(FILES.values())
lock, cfg, sent, bucket = threading.Lock(), {}, [0, 0], [0.0]


class Host(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    log_message = lambda *a: None

    def reply(self, status, headers, body=b""):
        self.send_response(status)
        for k, v in {"Content-Length": len(body), **headers}.items():
            self.send_header(k, str(v))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        with lock:
            sent[1] += 1
        tree = f"/api/models/{REPO}/tree/main"
        if self.path.startswith(tree):
            base, out = self.path[len(tree):].strip("/"), {}
            for f, size in FILES.items():
                if not base or f.startswith(base + "/"):
                    head, _, rest = f[len(base) + 1 if base else 0:].partition("/")
                    path = f"{base}/{head}" if base else head
                    out[path] = {"type": "directory" if rest else "file", "path": path, "size": 0 if rest else size}
            return self.reply(200, {"Content-Type": "application/json"}, json.dumps(list(out.values())).encode())
        # The real host redirects to a CDN; so does this one.
        if "/resolve/main/" in self.path:
            return self.reply(302, {"Location": "/cdn/" + self.path.split("/resolve/main/")[1]})
        name = self.path.removeprefix("/cdn/")
        if name not in FILES:
            return self.reply(404, {})
        size, m = FILES[name], re.match(r"bytes=(\d+)-", self.headers.get("Range", ""))
        at = int(m[1]) if m else 0
        self.send_response(206 if at else 200)
        self.send_header("Content-Length", str(size - at))
        self.send_header("ETag", 'W/"weak"')
        if at:
            self.send_header("Content-Range", f"bytes {at}-{size - 1}/{size}")
        self.end_headers()
        with lock:
            hit = cfg.get("drop") and cfg["drop"][0] in name
            stop = cfg.pop("drop")[1] if hit else None
        with open(os.path.join(SRC, name), "rb") as f:
            f.seek(at)
            try:
                while at < size:
                    if stop is not None and at >= stop:
                        self.close_connection = True
                        return self.connection.close()
                    part = f.read(65536)
                    if cfg.get("rate"):
                        with lock:
                            bucket[0] = max(bucket[0], time.monotonic()) + len(part) / cfg["rate"]
                            wait = bucket[0] - time.monotonic()
                        time.sleep(max(0, wait))
                    self.wfile.write(part)
                    at += len(part)
                    with lock:
                        sent[0] += len(part)
            except OSError:
                self.close_connection = True


def fresh(**config):
    shutil.rmtree(HOME, ignore_errors=True)
    os.makedirs(MODELS)
    cfg.clear(); cfg.update(config)
    sent[:] = [0, 0]; bucket[0] = 0.0


def run(args, limit=None):
    """Return (exit code or None when killed at the limit, output)."""
    env = {"HOME": HOME, "CFFIXED_USER_HOME": HOME, "MURMUR_LOG_SHIPPER": "off", "TMPDIR": f"{ROOT}/tmp",
           "PATH": "/usr/bin:/bin", "REGISTRY_URL": BASE, "NO_PROXY": "127.0.0.1"}
    p = subprocess.Popen(["sandbox-exec", "-f", f"{ROOT}/guard.sb", *args], env=env, cwd=ROOT, stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, start_new_session=True)
    # Keep stdin open: the worker treats its end as "the app is gone" and exits.
    killed = threading.Event()
    timer = threading.Timer(limit or 3600, lambda: (killed.set(), os.killpg(p.pid, 9)))
    timer.start()
    out = p.stdout.read()
    code = p.wait()
    timer.cancel()
    return (None if killed.is_set() else code), out


def worker(*extra, limit=None):
    return run([UI, "--coreml-install-worker-v1", MODEL, *extra], limit)


def download(limit=None):
    return run([LIB, "--ignored", "--nocapture", "--exact", "coreml_fetch::tests::harness_fetch"], limit)


def before(limit=None):
    return worker(limit=limit)[0] == 0


def after(limit=None):
    """`limit` cuts the download, as quitting the app would; loading is separate."""
    code, out = download(limit)
    print("   ", *re.findall(r"RESULT.*", out))
    return code == 0 and worker("--local-only")[0] == 0


def attempts(label, install, limit, most):
    began = time.time()
    for n in range(1, most + 1):
        ok = install(limit)
        print(f"  {label} attempt={n} installed={ok} total_bytes={sent[0]} refetched={max(0, sent[0] - TOTAL)}")
        if ok:
            break
    print(f"RESULT {label} installed={ok} attempts={n} bytes={sent[0]} refetched={max(0, sent[0] - TOTAL)} wall={time.time() - began:.1f}", flush=True)


def clean():
    for name, install in (("before", before), ("after", after)):
        fresh(); attempts(f"clean/{name}", install, None, 1)


def drop():
    for name, install in (("before", before), ("after", after)):
        fresh(drop=(JOINT, 6_000_000)); attempts(f"drop_at_98%/{name}", install, None, 1)


def slow():
    # 3 Mbps against the 600 s limit, both scaled 100x: 37.5 MB/s and 6 s.
    # The new path has no total limit, so its download runs to the end.
    fresh(rate=37_500_000); attempts("3mbps_600s_limit/before", before, 6, 3)
    fresh(rate=37_500_000); attempts("3mbps_600s_limit/after", after, None, 1)


def kill():
    # The app dies 6 s into a 5 Mbps (scaled 100x) download, every time.
    fresh(rate=62_500_000); attempts("killed_every_6s/before", before, 6, 3)
    fresh(rate=62_500_000); attempts("killed_every_6s/after", after, 6, 4)


def load_failure():
    """A load that fails must not download, and must not cost the staged files."""
    fresh(); download()
    os.truncate(f"{MODELS}/parakeet-tdt-0.6b-v3/{ENCODER}/weight.bin", 1000)
    open(f"{MODELS}/parakeet-tdt-0.6b-v3/Decoder.mlmodelc/model.mil", "w").write("broken")
    was, code = list(sent), worker("--local-only")[0]
    print(f"RESULT load_failure exit={code} requests={sent[1] - was[1]} cache_left={os.path.exists(f'{MODELS}/parakeet-tdt-0.6b-v3')}")
    ok = after()
    print(f"RESULT load_failure/retry installed={ok} extra_bytes={sent[0] - was[0]}")


if __name__ == "__main__":
    os.makedirs(f"{ROOT}/tmp", exist_ok=True)
    real = os.path.expanduser("~/Library")
    with open(f"{ROOT}/guard.sb", "w") as f:
        f.write('(version 1)(allow default)(deny network-outbound (remote ip))'
                f'(allow network-outbound (remote ip "localhost:*"))(deny file-write* (subpath "{real}"))')
    server = ThreadingHTTPServer(("127.0.0.1", 0), Host)
    server.daemon_threads = True
    BASE = f"http://127.0.0.1:{server.server_port}"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    for scenario in sys.argv[4:]:
        globals()[scenario]()
