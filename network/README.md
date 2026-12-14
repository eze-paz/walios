# network/

The server you run to give walios internet access: a WISP relay (TCP over WebSocket), so
`git`, `pip`, `npm` and `ssh` in the tab reach the network. `node network/wisp-standalone.mjs`
starts it; the top-level README says how to point a page at it. The kernel's side of the
connection is `kernel/wisp-worker.js`.
