# Networking (WISP)

The page has no network until you point it at a relay. Run one:

```
cd network && WISP_ENABLED=1 WISP_ALLOW_HOSTS='github.com,*.githubusercontent.com,pypi.org,files.pythonhosted.org,registry.npmjs.org' node wisp-standalone.mjs 6970
```

Then open `demos/terminal.html?wisp=ws://127.0.0.1:6970/wisp` once. The URL is remembered in
localStorage, and an empty `?wisp=` clears it.

- **Allow-list.** The relay only reaches the hosts and ports you allow, and it can require
  a token (`WISP_TOKEN`). Do not expose an open relay.
- **Limits.** For a relay strangers can reach: `WISP_ALLOW_ORIGINS` (which sites may use it; only
  browsers are bound by that), `WISP_MAX_CONNS`, `WISP_MAX_CONNS_PER_IP`, `WISP_MAX_MB_PER_DAY`,
  `WISP_MAX_MB_PER_DAY_PER_IP`, `WISP_MAX_REQUESTS_PER_MIN_PER_IP`, `WISP_DENY_HOSTS`, and
  `WISP_TRUST_PROXY=1` behind a proxy that sets `X-Real-IP`.
- **No third-party relays.** Public WISP relays will not work: the TLS-terminating
  connection type and the DNS/ICMP frames Walios uses are extensions of this relay.

The public [desktop demo](https://eze-paz.github.io/walios/demos/desktop.html) has a small relay of its own, with a
daily allowance per visitor; `?wisp=` points it at yours.
