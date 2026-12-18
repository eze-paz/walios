// NETPAGE file: waits for the script inside Linux to say "stats" (it creates /tmp/ready? no: waits a fixed time), then prints the network's counters
await new Promise((r) => setTimeout(r, +(globalThis.STATS_AFTER || 9000))); return JSON.stringify(await net.stats());
