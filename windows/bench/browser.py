# SPDX-License-Identifier: MPL-2.0
"""Run one browser on a disposable profile through a private DevTools pipe."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import msvcrt
import os
from pathlib import Path
import queue
import shutil
import struct
import subprocess
import threading
import time
import zlib

from bench import winapi

CONFIGS = {"core": (), "blocking": ("blocking",), "recall": ("recall",), "both": ("blocking", "recall")}
WORKLOAD = 1  # Raise this when the pages, rules, flags or timings change. Old results stop being comparable.
SCRIPTS = 30
RULE_BYTES = 120 * 1024
FLAGS = (
    "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-component-update",
    "--disable-sync", "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE *.localhost",
    # Another program covering the window must not turn painting off halfway through a sample.
    "--disable-features=CalculateNativeWinOcclusion",
    "--window-position=40,40", "--window-size=1280,860", "--force-device-scale-factor=1",
)


def rules():
    """A repeatable list just under the 128 KiB editor limit, with one rule the pages hit."""
    lines, size, index = ["/canary.js$script"], 18, 0
    while True:
        line = (f"||host{index}.invalid^$script", f"/unused-{index}/*$image", f"||list{index}.invalid/path/{index}^")[index % 3]
        if size + len(line) + 1 > RULE_BYTES:
            return "\n".join(lines) + "\n"
        lines.append(line)
        size, index = size + len(line) + 1, index + 1


def _png(seed, side=480):
    """A noisy picture, so decoding and compression cost something realistic."""
    value, rows = seed + 1, bytearray()
    for _ in range(side):
        row = bytearray(side * 3)
        for x in range(0, len(row), 24):
            value = (value * 1103515245 + 12345) & 0x7FFFFFFF
            row[x:x + 24] = bytes([(value >> 16) & 255, (value >> 8) & 255, value & 255]) * 8
        rows += b"\0" + row
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", side, side, 8, 2, 0, 0, 0)) +
            chunk(b"IDAT", zlib.compress(bytes(rows), 6)) + chunk(b"IEND", b""))


class Site:
    """Loopback pages. Every tab uses its own site, and all of them share one script host."""

    def __init__(self):
        words = "harbor finch meadow lantern orchard gravel copper willow ribbon thunder".split()
        text = "".join("<p>" + " ".join(words[(i * 7 + j * 3) % 10] for j in range(60)) + "</p>" for i in range(250))
        images = [_png(i) for i in range(4)]
        requests = self.requests = []

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self):
                host = self.headers.get("Host", "")
                if self.path.startswith("/image"):
                    kind, body = "image/png", images[int(self.path[6])]
                elif self.path.endswith(".js"):
                    kind = "text/javascript"
                    body = (b"window.canary = true;" if self.path == "/canary.js" else
                            b"window.scripts = (window.scripts || 0) + 1;" + b"/* padding */" * 300)
                elif self.path == "/":
                    kind = "text/html; charset=utf-8"
                    shared = "http://cdn.localhost:" + host.partition(":")[2]
                    body = ("<!doctype html><link rel=icon href=data:,><title>" + host.split(".")[0] + "</title>" +
                            "".join(f"<script src={shared}/part{i}.js></script>" for i in range(SCRIPTS)) +
                            f"<script src={shared}/canary.js></script>" +
                            "".join(f"<img src=/image{i} width=480 height=480>" for i in range(4)) + text).encode()
                else:
                    self.send_error(404)
                    return
                requests.append(self.path)
                self.send_response(200)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        class Server(ThreadingHTTPServer):
            daemon_threads = True
            request_queue_size = 256  # The default of 5 refuses connections when many scripts load together.

            def handle_error(self, *_):
                pass  # The browser drops spare connections when a tab closes.

        self.server = Server(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def url(self, index):
        return f"http://site{index:02}.localhost:{self.port}/"

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class Pipe:
    """The DevTools protocol over two inherited handles, so no port is opened."""

    def __init__(self):
        self.child_read, self.write = os.pipe()
        self.read, self.child_write = os.pipe()
        self.handles = [msvcrt.get_osfhandle(fd) for fd in (self.child_read, self.child_write)]
        for handle in self.handles:
            os.set_handle_inheritable(handle, True)
        self.next, self.replies, self.lock = 0, {}, threading.Lock()

    def started(self):
        os.close(self.child_read)
        os.close(self.child_write)
        threading.Thread(target=self._receive, daemon=True).start()

    def _receive(self):
        data = b""
        while True:
            try:
                chunk = os.read(self.read, 1 << 20)
            except OSError:
                chunk = b""
            if not chunk:
                break
            data += chunk
            *messages, data = data.split(b"\0")
            for message in map(json.loads, messages):
                with self.lock:
                    waiting = self.replies.pop(message.get("id"), None)
                if waiting:
                    waiting.put(message)
        with self.lock:
            for waiting in self.replies.values():
                waiting.put({"error": {"message": "the browser closed the pipe"}})
            self.replies.clear()

    def send(self, method, params=None, session=None, timeout=30):
        reply = queue.Queue()
        with self.lock:
            self.next += 1
            number = self.next
            self.replies[number] = reply
        message = {"id": number, "method": method, "params": params or {}}
        if session:
            message["sessionId"] = session
        os.write(self.write, json.dumps(message).encode() + b"\0")
        try:
            result = reply.get(timeout=timeout)
        except queue.Empty:
            raise TimeoutError(f"{method} timed out") from None
        if "error" in result:
            raise RuntimeError(f"{method}: {result['error']['message']}")
        return result["result"]

    def close(self):
        for fd in (self.write, self.read):
            try:
                os.close(fd)
            except OSError:
                pass


class Tab:
    def __init__(self, pipe, target):
        self.pipe, self.target = pipe, target
        self.session = pipe.send("Target.attachToTarget", {"targetId": target, "flatten": True})["sessionId"]

    def call(self, method, params=None):
        return self.pipe.send(method, params, self.session)

    def js(self, expression):
        reply = self.call("Runtime.evaluate", {"expression": expression, "returnByValue": True, "awaitPromise": True})
        if "exceptionDetails" in reply:
            raise RuntimeError(reply["exceptionDetails"].get("exception", {}).get("description", "page error"))
        return reply["result"].get("value")

    def wait(self, expression, timeout=15, step=0.05):
        deadline = time.perf_counter() + timeout
        while time.perf_counter() < deadline:
            try:
                if self.js(expression):
                    return
            except RuntimeError as error:
                if "context" not in str(error).lower():  # The document can be replaced while it loads.
                    raise
            time.sleep(step)
        raise TimeoutError(f"{expression} never became true")

    def press(self, selector):
        point = self.js(f"(() => {{const el = document.querySelector({json.dumps(selector)});"
                        "if (!el || el.disabled) return null; el.scrollIntoView({block: 'center'});"
                        "const r = el.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2}})()")
        if not point:
            raise RuntimeError(f"Missing or disabled control {selector}")
        for kind in ("mousePressed", "mouseReleased"):
            self.call("Input.dispatchMouseEvent", {"type": kind, **point, "button": "left", "clickCount": 1})

    def detach(self):
        self.pipe.send("Target.detachFromTarget", {"sessionId": self.session})


class Browser:
    def __init__(self, app, data, extra=()):
        self.exe = Path(app) / "wayfinch.exe"
        self.pipe, self.job = Pipe(), winapi.Job()
        startup = subprocess.STARTUPINFO()
        startup.lpAttributeList = {"handle_list": self.pipe.handles}
        command = [str(self.exe), f"--user-data-dir={data}", "--remote-debugging-pipe",
                   "--remote-debugging-io-pipes=" + ",".join(map(str, self.pipe.handles)), *FLAGS, *extra]
        self.started = time.perf_counter()
        self.process = subprocess.Popen(command, startupinfo=startup, close_fds=True, cwd=self.exe.parent,
                                        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        # The first child starts long after this call. check_processes confirms that none escaped.
        self.job.add(self.process._handle)
        self.pipe.started()

    def first_tab(self, timeout=60):
        deadline = time.perf_counter() + timeout
        while time.perf_counter() < deadline:
            targets = self.pipe.send("Target.getTargets", timeout=timeout)["targetInfos"]
            for target in targets:
                if target["type"] == "page" and target["url"].startswith("chrome://newtab"):
                    return Tab(self.pipe, target["targetId"])
            time.sleep(0.01)
        raise TimeoutError("The new tab page did not open")

    def wait_ready(self):
        """Return milliseconds from the launch call until the new tab accepts input."""
        tab = self.first_tab()
        tab.wait('!!document.documentElement?.hasAttribute("data-ready")', timeout=60, step=0.01)
        return tab, (time.perf_counter() - self.started) * 1000

    def startup_histograms(self, timeout=15):
        """Read the engine's own single-value startup timings, in milliseconds."""
        wanted = {"Startup.BrowserWindowDisplay": "window_ms",
                  "Startup.FirstWebContents.FirstContentfulPaint": "first_paint_ms"}
        deadline = time.perf_counter() + timeout
        while True:
            found = {}
            for item in self.pipe.send("Browser.getHistograms", {"query": "Startup."})["histograms"]:
                if item["name"] in wanted and item["count"] == 1:
                    found[wanted[item["name"]]] = item["sum"]
            if len(found) == len(wanted) or time.perf_counter() > deadline:
                return found
            time.sleep(0.25)

    def open(self, url):
        """Load a page in a new foreground tab and return its load time in milliseconds."""
        started = time.perf_counter()
        tab = Tab(self.pipe, self.pipe.send("Target.createTarget", {"url": "about:blank"})["targetId"])
        reply = tab.call("Page.navigate", {"url": url})
        if reply.get("errorText"):
            raise RuntimeError(f"Could not load a test page: {reply['errorText']}")
        tab.js("new Promise(done => document.readyState === 'complete' ? done() : addEventListener('load', () => done()))")
        return tab, (time.perf_counter() - started) * 1000

    def check_modules(self, expected):
        """Confirm which optional packages this browser process really loaded."""
        folder = str(self.exe.parent / "wayfinch-modules").lower()
        loaded = {Path(name).stem.lower() for name in winapi.modules(self.process.pid)
                  if str(Path(name).parent).lower() == folder}
        if loaded != set(expected):
            raise RuntimeError(f"Expected packages {sorted(expected)}, but {sorted(loaded)} are loaded")

    def memory(self):
        """Total and browser-process private commit and working set in MiB."""
        total_commit = total_working = count = 0
        own = (0, 0)
        for pid in self.job.pids():
            try:
                commit, working = winapi.memory(pid)
            except OSError:
                if pid in self.job.pids():
                    raise
                continue  # It ended between the two calls.
            total_commit, total_working, count = total_commit + commit, total_working + working, count + 1
            if pid == self.process.pid:
                own = commit, working
        mib = 2**20
        return {"commit_mb": total_commit / mib, "working_mb": total_working / mib, "browser_commit_mb": own[0] / mib,
                "processes": count}

    def cycles(self):
        result = {}
        for pid in self.job.pids():
            try:
                result[pid] = winapi.cycles(pid)
            except OSError:
                if pid in self.job.pids():
                    raise
        return result

    def close(self, clean=True):
        """Close normally so the profile is saved, or end everything after a failure."""
        try:
            if clean:
                try:
                    self.pipe.send("Browser.close", timeout=20)
                except (RuntimeError, TimeoutError, OSError):
                    pass  # The pipe can close before the reply.
                self.process.wait(20)
                if self.process.returncode:
                    raise RuntimeError(f"The browser exited with code {self.process.returncode}")
                deadline = time.perf_counter() + 20
                while self.job.pids():
                    if time.perf_counter() > deadline:
                        raise RuntimeError("Browser processes were left behind after closing")
                    time.sleep(0.02)
        finally:
            self.job.close()
            self.pipe.close()
            self.process.wait(20)


@contextmanager
def running(app, data, extra=()):
    browser = Browser(app, data, extra)
    try:
        yield browser
    except BaseException:
        browser.close(clean=False)
        raise
    browser.close()


def select_modules(app, expected):
    """Leave exactly these optional files installed. Moving them keeps the file cache as it was."""
    active, parked = Path(app) / "wayfinch-modules", Path(app).parent / "parked-modules"
    active.mkdir(exist_ok=True)
    parked.mkdir(exist_ok=True)
    for name in ("blocking", "recall"):
        source, target = (parked, active) if name in expected else (active, parked)
        if (source / f"{name}.dll").exists():
            (source / f"{name}.dll").replace(target / f"{name}.dll")
        elif not (target / f"{name}.dll").exists():
            raise ValueError(f"The runtime has no {name} package")


def write_profile(data, expected, seed):
    """Create the saved choices that the feature page would write, with synthetic data."""
    folder = Path(data) / "Default" / "Wayfinch"
    if "recall" in expected:
        folder.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run([str(seed), str(folder)], check=True, stdout=subprocess.DEVNULL,
                       creationflags=subprocess.CREATE_NO_WINDOW)
    else:
        folder.mkdir(parents=True, exist_ok=True)
    if "blocking" in expected:
        (folder / "blocking.txt").write_text(rules(), encoding="utf-8", newline="\n")
    (folder / "modules.json").write_text(json.dumps(
        {"version": 1, "installed": [{"id": name, "enabled": True} for name in expected]}), encoding="utf-8")


def make_profile(app, data, config, site, seed):
    """Run a new profile once, prove its features work and leave a clean template."""
    expected = CONFIGS[config]
    select_modules(app, expected)
    write_profile(data, expected, seed)
    with running(app, data) as browser:
        tab, _ = browser.wait_ready()
        # The visible welcome card belongs to a first run, not to a returning start.
        tab.js('document.querySelector("#dismiss-welcome")?.checkVisibility() && document.querySelector("#dismiss-welcome").click()')
        browser.check_modules(expected)
        page, _ = browser.open(site.url(0))
        found = page.js("({scripts: window.scripts, canary: !!window.canary})")
        if found != {"scripts": SCRIPTS, "canary": "blocking" not in expected}:
            raise RuntimeError(f"Request blocking check failed for {config}: {found}")
        # Every template visits the same pages, so only the features differ between configurations.
        features, _ = browser.open("chrome://wayfinch/")
        features.wait('typeof busy !== "undefined" && !busy')
        if "recall" in expected:
            features.js('query.value = "saffron"')
            features.press("#search button")
            features.wait('!busy && results.innerText.includes("Balcony garden")')
        time.sleep(2)  # Let the first page save its state.


def copy_profile(template, data):
    shutil.rmtree(data, ignore_errors=True)
    shutil.copytree(template, data)
