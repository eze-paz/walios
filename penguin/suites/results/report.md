# walios suites: Penguin and walios run 50572385864 on 742e74ea

## Farm e2e (tests/farm/run.mjs, every package)

| engine | works / catalog | built | ran | outcomes |
|---|---|---|---|---|
| walios | 1279 / 1670 | 1364 | 1364 | pass 1279, trap 3, fail 39, differs 41, timeout 2 |
| penguin | 1298 / 1670 | 1364 | 1364 | pass 1298, differs 29, fail 35, timeout 2 |

### Pass in walios, not in Penguin: 8

- `iptables` (exe) penguin differs: iptables: Failed to initialize nft: Protocol not supported  [node host: iptables: Failed to initialize nft: Function not implemented]
- `iputils` (exe) penguin differs: /bin/ping: unrecognized option: - Usage ping [options] <destination> Options: <destination> DNS name or IP address -3 RTT precision (do not round up the result time) -a use audible ping -A use adaptiv  [node host: cap_ge
- `ipvsadm` (exe) penguin differs: modprobe: can't change directory to '/lib/modules': No such file or directory Can't initialize ipvs: Protocol not available Are you sure that IP Virtual Server is built in the kernel or as module?  [node host: Warning: I
- `libnl3` (exe) penguin differs: libnl tools version 3.12.0 Copyright (C) 2003-2010 Thomas Graf <tgraf@redhat.com> This program comes with ABSOLUTELY NO WARRANTY. This is free software, and you are welcome to redistribute it under ce  [node host: Error:
- `perl-encode-hanextra` (mod) penguin fail: Can't load '/usr/lib/perl5/vendor_perl/auto/Encode/HanExtra/HanExtra.so' for module Encode::HanExtra: /usr/lib/perl5/vendor_perl/auto/Encode/HanExtra/HanExtra.so: cannot load shared object at /usr/lib/perl5/5.44.0/XSLoad
- `pinentry` (exe) penguin differs: pinentry-curses (pinentry) 1.3.2 Copyright (C) 2016 g10 Code GmbH License GPLv2+: GNU GPL version 2 or later <https://www.gnu.org/licenses/> This is free software: you are free to change and redistrib  [node host: can't 
- `smartmontools` (exe) penguin differs: smartctl 7.5 2025-04-30 r5714 [wasm-linux-7.1.5-penguin] (local build) Copyright (C) 2002-25, Bruce Allen, Christian Franke, www.smartmontools.org smartctl comes with ABSOLUTELY NO WARRANTY. This is f  [node host: smartc
- `xmltoman` (mod) penguin fail: rc=2 Couldn't open --version: No such file or directory at /usr/bin/xmltoman line 220.

### Pass in Penguin, not in walios: 27

- `cksfv` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: cksfv: unrecognized option: -]
- `cpio` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: cpio (GNU cpio) 2.15]
- `cppunit` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: Error while parsing command line: while parsing option --versio]
- `ddate` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: usage: ddate [+format] [day month year]]
- `dmidecode` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: 3.7]
- `libbpf` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `libburn` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: cdrskin 1.5.8 : limited cdrecord compatibility wrapper for libburn]
- `libde265` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: libde265: unrecognized option: version]
- `libfido2` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: usage: fido2-assert -G [-bdhpruvw] [-t option] [-i input_file] [-o]
- `libidn2` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: idn2 (Libidn2) 2.3.8]
- `libjpeg-turbo` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: usage: libjpeg-turbo [switches] [inputfile]]
- `libnvme` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `libtool` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `libxdamage` (lib) walios fail: rc=1 hush: fork: Resource temporarily unavailable __rc=1 hush: fork: Resource temporarily unavailable
- `mini_httpd` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: usage: mini_httpd [-C configfile] [-D] [-S] [-E certfile] [-Y ciphe]
- `mt-st` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: mt-st v. 1.7]
- `mtx` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: mtx version 1.3.12]
- `musl-fts` (lib) walios fail: rc=1 hush: fork: Resource temporarily unavailable __rc=1 hush: fork: Resource temporarily unavailable
- `musl-locales` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: musl-locales: unrecognized option: version]
- `musl-obstack` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `open-isns` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: Open-iSNS version 0.102]
- `openvpn` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: OpenVPN 2.7.9 wasm32-unknown-linux-musl [SSL (OpenSSL)] [LZO] [LZ4] [EP]
- `py3-html5lib` (mod) walios trap: [host] trap in pid 101: RuntimeError: function signature mismatch
- `vulkan-loader` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `wipe` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: error: bad option: -]
- `x265` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: libnuma: Warning: Unable to determine max cpu (sched_getaffinity: Function]
- `yash` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: Yet another shell, version 2.61]

### Fail in both: 58

`abuild` `acf-core` `acf-weblog` `alpine-git-mirror-syncd` `alsa-utils` `apparmor` `arpon` `base64` `bats-core` `bmd-tools` `conntrack-tools` `crconf` `cutter` `czmq` `darkhttpd` `datefudge` `dmvpn` `f2fs-tools` `gcompat` `gptfdisk` `help2man` `in-sync` `iproute2` `iproute2-qos` `joe` `libdrm` `libeatmydata` `libepoxy` `libwebsockets` `lua-luassert` `lua-resty-core` `lua-resty-lrucache` `lua-yaml` `mrtg` `muon` `nload` `openssh` `perl-class-mix` `perl-convert-tnef` `perl-devel-checklib` `perl-list-someutils-xs` `perl-mixin-linewise` `perl-net-rblclient` `pjproject` `poppler` `postfix-policyd-spf-perl` `py3-cairo` `py3-dbus` `py3-py-cpuinfo` `py3-pytest-freezegun` `py3-virtualenv` `rarian` `ruby-racc` `socat` `subunit` `tk` `zip` `zmap`

## pjdfstest (tests/farm/pjdfstest.mjs)

| engine / place | ok | not ok | files | did not finish |
|---|---|---|---|---|
| penguin-fuse (coi/fuse) | 8574 | 215 | 238 | 0 |
| penguin-opfs (coi/opfs) | 8760 | 13 | 238 | 0 |
| penguin-ram (coi/ram) | 8769 | 1 | 238 | 0 |
| walios-fuse (coi/fuse) | 8576 | 213 | 238 | 0 |
| walios-opfs (coi/opfs) | 8658 | 14 | 238 | 2 |
| walios-ram (coi/ram) | 8758 | 12 | 238 | 0 |

Failures Linux does not have, per run: the `pjd-*.txt` files beside this report.

