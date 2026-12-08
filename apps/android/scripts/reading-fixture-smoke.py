#!/usr/bin/env python3
"""Exercise the reading fixture's Android HTTP contract without ADB or KVM."""
import json
import os
from pathlib import Path
import subprocess
import sys
from http.cookiejar import CookieJar
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener


THREAD = "/api/sessions/thread"
LIVE = "?trace=summary&compact=1"
MIB = 1024 * 1024


def smoke(origin):
    cookies = CookieJar()
    client = build_opener(ProxyHandler({}), HTTPCookieProcessor(cookies))

    def call(path, *, body=None, post=False, headers=None):
        return client.open(Request(origin + path, data=None if body is None else json.dumps(body).encode(),
                                   method="POST" if post else "GET", headers=headers or {}), timeout=10)

    def read(path, **kwargs):
        with call(path, **kwargs) as response:
            return json.load(response)

    def state():
        return read("/qa/state")

    def saved(path, params):
        return read(THREAD + path + "?" + urlencode(params), headers={"Cache-Control": "no-store"})

    def history(before, epoch, **projection):
        return saved("/history", {"before": before, "traceEpoch": epoch, **projection})

    def events(last):
        return call(THREAD + "/events" + LIVE, headers={"Accept": "text/event-stream", "Accept-Encoding": "identity",
                                                       "Cache-Control": "no-cache", "Last-Event-ID": last})

    live = THREAD + LIVE
    read("/api/auth/login", post=True, headers={"Content-Type": "application/json"},
         body={"email": "reading-fixture@example.test", "password": "round-nine-fixture-only"})
    first = read(live)
    opening = state()
    assert (opening["snapshots"]["thread"], opening["exportReads"]) == (1, []), opening
    assert first["history"]["before"] == "hist-a:72", first["history"]
    read("/api/auth/me")
    cold = read(live)
    reopened = state()
    assert (reopened["snapshots"]["thread"], reopened["exportReads"], reopened["requests"]) == (2, [], []), reopened
    assert reopened["auth"] == {"login": 1, "me": 1}, reopened["auth"]
    assert (cold["history"], cold["traceEpoch"], cold["cursor"]) == (first["history"], "hist-a", "host-a:0")

    headers = {"Content-Type": "application/json", "X-CSRF-Token": next(c.value for c in cookies if c.name == "bangent_csrf")}
    hit, = read(THREAD + "/search", post=True, headers=headers, body={"query": "needle", "view": "summary"})["hits"]
    assert (hit["messageIndex"], hit["before"]) == (2, "hist-a:3"), hit
    assert history(hit["before"], cold["traceEpoch"], trace="summary")["messages"][-1]["content"].startswith("needle ")
    live_only = state()
    assert live_only["exportReads"] == []
    assert live_only["requests"] == [{"id": "thread", "before": "hist-a:3", "epoch": "hist-a", "trace": "summary"}]
    expected = [None] + [f"host-a:{end}" for end in (72, 48, 30, 24, 18, 12, 6)]
    for limit, boundaries in ((False, expected), (True, expected[:3])):
        if limit:
            assert read("/qa/share-limit", post=True) == {"shareLimit": True}
        start = len(state()["exportReads"])
        snapshot = saved("", {"compact": "1"})
        assert (snapshot["traceEpoch"], snapshot["cursor"]) == (cold["traceEpoch"], cold["cursor"])
        boundary = snapshot["history"]["before"]
        rows = len(snapshot["view"]["messages"])
        for before in boundaries[1:]:
            assert before == boundary, (before, boundary)
            page = history(before, snapshot["traceEpoch"], compact="1")
            rows += len(page["messages"])
            boundary = page["before"]
        observed = state()
        reads = observed["exportReads"][start:]
        assert [(item["id"], item["before"]) for item in reads] == [("thread", b) for b in boundaries], reads
        assert all(observed[key] == live_only[key] for key in ("snapshots", "requests")), observed
        size = sum(item["bytes"] for item in reads)
        if limit:
            assert boundary == "host-a:47" and len(page["messages"]) == 1 and size > 8 * MIB and size - reads[-1]["bytes"] < 8 * MIB
        else:
            assert rows == 96 and boundary is None and MIB < size < 8 * MIB
        print(f"{'Over-limit' if limit else 'Complete'} export: {len(reads)} compact reads, {size} response bytes")

    for before, epoch in (("hist-a:72", "hist-a"), ("host-a:72", "hist-old")):
        try:
            history(before, epoch, compact="1")
        except HTTPError as error:
            assert error.code == 409 and json.load(error) == {"error": {"code": "stale-cursor"}}
        else:
            raise AssertionError(f"Compact history accepted {before=} with {epoch=}")
    assert state()["exportReads"] == observed["exportReads"]

    earlier = history(cold["history"]["before"], cold["traceEpoch"], trace="summary")
    assert earlier["before"] == "hist-a:48" and len(earlier["messages"]) == 24
    later = saved("/history", {"after": "hist-a:47", "traceEpoch": cold["traceEpoch"], "trace": "summary"})
    assert later["after"] == "hist-a:71" and later["messages"][0]["content"].startswith("Saved 47\n"), later["after"]
    assert saved("/history", {"after": "hist-a:90", "traceEpoch": cold["traceEpoch"], "trace": "summary"})["after"] is None
    try:
        saved("/history", {"after": "hist-a:47", "traceEpoch": "hist-old", "trace": "summary"})
    except HTTPError as error:
        assert error.code == 409
    else:
        raise AssertionError("Forward history accepted a stale trace epoch")
    before_resets = state()
    reset_cursor = cold["cursor"]
    for count in range(3, 6):
        with events(reset_cursor) as stream:
            assert stream.readline() == b": fixture ready\n" and stream.readline() == b"\n"
            assert state()["threadSince"] == reset_cursor
            reset = read("/qa/reset", post=True)
            assert (reset["host"], reset["revision"]) == ("host-a", "hist-a") and reset["listeners"] > 0, reset
            assert stream.readline() == f"id: {reset['cursor']}\n".encode()
            assert json.loads(stream.readline().removeprefix(b"data: ")) == {"type": "bangent_reset"}
        refreshed = read(live)
        reset_cursor = refreshed["cursor"]
        assert (reset_cursor, refreshed["history"], refreshed["traceEpoch"]) == (reset["cursor"], cold["history"], cold["traceEpoch"])
        observed = state()
        assert observed["snapshots"]["thread"] == count, observed
        assert all(observed[key] == before_resets[key] for key in ("exportReads", "requests")), observed
    with events(reset_cursor) as stream:
        assert stream.readline() == b": fixture ready\n" and state()["threadSince"] == reset_cursor

    print("Live/cold snapshots, saved search, earlier history, stale cursors, and 3 same-version SSE resets/reconnects passed")


if __name__ == "__main__":
    fixture = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("reading-fixture.mjs")
    with subprocess.Popen(["bun", str(fixture.resolve())], stdout=subprocess.PIPE, text=True,
                          env={**os.environ, "PORT": "0", "SHARE_QA": "1"}) as server:
        try:
            line = server.stdout.readline()
            _, sep, rest = line.partition(" at http://127.0.0.1:")
            assert sep and rest.split(" ", 1)[0].isdecimal(), f"Fixture did not bind loopback: {line!r}"
            smoke("http://127.0.0.1:" + rest.split(" ", 1)[0])
        finally:
            server.terminate()
