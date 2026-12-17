# Network: Linux reaches the outside through a WISP relay, and the page reaches programs in Linux

**It works in Chromium and Firefox: `wget`, `nc`, Python's `urllib`, `ssl`, `socketserver` and `asyncio` run unchanged through a WISP relay, and
the page reaches servers inside Linux. WebKit is only partly tested (below).**

## Results (17 Dec 2026, Mac mini, test relay and servers on 127.0.0.1)

| check | Chromium 159 | Firefox | WebKit (on the PC) |
|---|---|---|---|
| all network tests, shared memory (`BLOCKS=4095`) | 50 ok, 0 failed | 50 ok, 0 failed | shell part 19 ok up to the 100 programs; see below |
| the same, separate memories | 50 ok, 0 failed | 50 ok, 0 failed | not run |
| with walios's own relay, unchanged | 43 ok, 7 failed (its limits, below) | not run | not run |
| full check of `CLAUDE.md`: fork, Python, stop, start, fork separate | 18, 15, 12, 16, 18 ok | 18, 15, 12, 16, 18 ok | 18, 15, 12 ok, start: no result, 18 ok |

The WebKit column of the full check ran before the last commits (pool fix, t-stop.sh, no wait for known destinations); it was not repeated.
`t-start.sh` in WebKit gave no output and was ended by the time limit; whether `main` does the same was not checked.
Without Linux: `node t-net-router.mjs`, 10 of 10, including 5 of 100 packets lost. With no relay at all (`NET=none`, Chromium, by hand): "Network unreachable" and "bad address"
at once, the router itself answers ping.

What the 50 cover: 50 MB down and up with checksums; 100 connections at once (100 programs, and 100 in one program); a program that does not read
(the server stopped at 6,160,384 of 100,000,000 bytes in Chromium, 14,876,672 in Firefox, and the rest came later, correct); names; refused,
unreachable and blocked hosts; close, half close and reset in both directions; UDP; ping; TLS; and from the page: web servers on all addresses, on 127.0.0.1 only
and on 10.0.2.15 only, 50 MB each way, 100 connections, a page that does not read.

Speed against walios, same relay and server, taking turns in one browser, best time in ms (`TIMING=1 BLOCKS=4095 node -r ./pw-159.cjs net-compare.mjs`):

| | Chromium: Penguin | walios | Firefox: Penguin | walios |
|---|---|---|---|---|
| 50 MB down | 95 | 104 | 162 | 74 |
| 50 MB up | 141 | 117 | 287 | 168 |
| 200 round trips of 10 bytes | 33 | 1480 | 53 | 1126 |
| 50 web requests, one after another | 41 | 404 | 56 | 302 |

With walios's own relay (`RELAY=walios`, Chromium): down 104 and 102, up 106 and 110, round trips 137 and 1479, requests 40 and 400.
Not comparable with walios: the page reaching a server inside, UDP on this relay.

## WebKit: what is not tested

On the PC WebKit needs minutes (1.7 GB of memory was free) and runs hit the time limit. Passed there: the shell part up to the slow reader (19 checks: 50 MB down
and up, errors, close), and of the page part, on an earlier commit, the five small checks and 50 MB from Linux (14 s). In the last runs only the first 2 or 3 checks
fitted in the 110 s. **Not tested: the Python part (except names), the rest of the page part, 100 connections at once, separate memories, speed.** To run, on a Mac with somebody logged in:

```
sh t-net-all.sh <log folder> webkit
BLOCKS= sh t-net-all.sh <log folder> webkit
TIMING=1 BLOCKS=4095 BROWSER=webkit node -r ./pw-159.cjs net-compare.mjs 3
BROWSER=webkit BLOCKS=4095 TMO=110 node -r ./pw-159.cjs run-chrome.mjs linux "$(cat t-start.sh)" 4
```

For penguin-webkit: 100 programs at once freeze WebKit on the PC with no network device too, shared memory, one run:
`for i in $(seq 1 100); do (echo c$i; sleep 2; echo x) | cat >/tmp/c$i & done; wait` never ends and the page stops answering.
With the network, Linux reported its card stuck ("NETDEV WATCHDOG") at that point and the page stopped 30 s later; that both have one cause is likely, not shown.
`t-net-all.sh` therefore leaves the 100 programs out in WebKit.

## Which way, and why

Ethernet: Linux gets an ordinary network card and does TCP/IP itself; the far end of the cable is a router in JavaScript.
A socket layer in the adapter would have to imitate poll, epoll, non-blocking connects, timeouts, /proc/net and every socket option (what walios
does now), and loopback and outside connections would live in two different worlds. vsock is another address family, so `wget` and Python
would have to be changed. With Ethernet, programs get Linux's own behaviour, and the JavaScript only has to speak TCP to one well-behaved neighbour.

## Parts

| file | what it does |
|---|---|
| `net-host.js` | page side: `createNetwork({ relay })` gives the device, kernel arguments and files; `net.connect(port)`, `net.fetch(port, path)`, `net.stats()` |
| `net-worker.js` | the worker that holds the parts below |
| `net-nic.js` | the virtio network card; TCP data passes in pieces of up to 64 KB, without checksums |
| `net-router.js` | ARP, IP, ping, UDP and the far end of every TCP connection |
| `net-wisp.js` | WISP connections to the relay; names |
| `net-relay.mjs`, `net-testservers.mjs`, `net-hook.mjs` | test relay, test servers, the runners' `NET=1` |
| `net-compare.mjs`, `t-net*` | speed against walios; tests |

How it behaves:
- Addresses are fixed, as in QEMU: Linux 10.0.2.15, gateway 10.0.2.2, names 10.0.2.3. The kernel sets them from its command line (`ip=`), and
  `/etc/resolv.conf` is a link to `/proc/net/pnp`. No DHCP: this kernel has no packet sockets, so `udhcpc` cannot run.
- A connection is answered only when the relay has connected, so refused and unreachable hosts give the normal errors.
- Outgoing: Linux may have 1 MB per connection on its way to the relay. Incoming: above 2 MB waiting for a program the relay is asked to pause (`fa`).
- More than 30 connections open another WebSocket, because walios's relay allows 32 on one.
- The page's connections go to 127.0.0.1 inside Linux first (`route_localnet`), then to 10.0.2.15, so servers on either address are reached.

## What the relay should learn

WISP 1 cannot say "connected" or "I have finished sending". The test relay can, in a way older clients skip: an INFO packet (type 05, WISP 2's
format) before the first CONTINUE names two features: `05` = a CONTINUE for a stream once it is connected, `fb` = a packet `fb` ends one direction.
With a relay that lacks them, as walios's does:
- a connection counts as made after 100 ms (`grace`); a refusal that comes later shows as "connection reset" instead of "refused";
- after a program has finished sending (`nc`, `shutdown`), the connection closes once nothing has come back for 5 s (`linger`).

Expected failures with walios's relay (`NET=walios sh t-net-all.sh <folder> chromium`): unreachable and blocked hosts show as "Connection refused" (three checks, the
connection errors in Python among them), half close (two checks; the server is never told that the program has finished sending, so it does not answer), a reset by a program reaches the server as a close, no UDP.
To spare the 100 ms, a destination that sent data in the last 5 minutes is taken as connected at once.
The relay must use `fb` only after the client has named it in an INFO packet of its own (ours does): walios waited for ever on a relay that did not.

## Limits

- IPv4 only; no DHCP; no raw packets (`tcpdump`); TTL is ignored, so `traceroute` shows nothing useful.
- Names: only A records, from the relay. Other types only with `doh: <address>` (DNS over HTTPS), which is not tested. A relay without RESOLVE gives made-up
  addresses in 198.18.0.0/15 that stand for the name; not tested in a browser.
- Ping asks the relay; only whether the host answers is real, not the time.
- A relay that ignores `fa` cannot be held back: a slow reader then fills the worker's memory. Walios's relay understands it.
- The outside cannot connect in, only the page can.
- walios's rules for allowed hosts and its built-in host services are not carried over, nor are serial ports and its TLS done by the relay.
- If the relay goes away, its connections are reset; the next connection opens a new WebSocket. Not tested.

## Changes in other people's files

- `wali-adapter.js`: walios's libc writes "ignore this signal" as -2, Linux as 1; Python crashed when it wrote to a closed connection. Consequence: programs a script starts with `&`
  ignore SIGINT, as in Linux. `t-stop.sh` asks for it now, and waits until Python is ready (2 s were too short on the busy Mac). penguin-packages changed the same lines of `t-stop.sh`: either version will do, this one also waits.
- `pool.js`: penguin-packages' fix, taken over (4fa58c4). Without it `asyncio` hung or failed at random in shared memory; with it 60 of 60 in Chromium and Firefox.
- `run-chrome.mjs`, `run-node.mjs`: `NET=1`, `NETPAGE=<file>`, `NETCFG=<json>`. `patch-host.mjs`: copies `net-*.js`.
