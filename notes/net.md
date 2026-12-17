# Network: Linux reaches the outside through a WISP relay, and the page reaches programs in Linux

DRAFT_RESULT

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
