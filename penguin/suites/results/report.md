# walios suites: Penguin and walios run 50563497997 on e6f71aef

## Farm e2e (tests/farm/run.mjs, every package)

| engine | works / catalog | built | ran | outcomes |
|---|---|---|---|---|
| walios | 1284 / 1670 | 1364 | 1364 | pass 1284, trap 3, fail 37, differs 38, timeout 2 |
| penguin | 1002 / 1670 | 1364 | 1364 | pass 1002, differs 38, fail 321, timeout 3 |

### Pass in walios, not in Penguin: 302

- `amavis` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `brotli` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `cython` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `dkimproxy` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `e2fsprogs` (exe) penguin differs: BusyBox v1.36.1 (2026-12-14 00:43:06 UTC) multi-call binary. Usage: chattr [-R] [-v VERSION] [-p PROJID] [-+=AacDdijsStTu] FILE... Change ext2 file attributes -R Recurse -v NUM Set version/generation   [node host: Usage:
- `ed` (exe) penguin differs: /bin/ed: unrecognized option: version BusyBox v1.36.1 (2026-12-14 00:43:06 UTC) multi-call binary. Usage: ed [-p PROMPT] [-s] [FILE]  [node host: GNU ed 1.22.6]
- `fail2ban` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `gyp` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `gzip` (exe) penguin differs: /bin/gzip: unrecognized option: version BusyBox v1.36.1 (2026-12-14 00:43:06 UTC) multi-call binary. Usage: gzip [-cfkdt] [FILE]... Compress FILEs (or stdin) -d Decompress -c Write to stdout -f Force   [node host: gzip 1
- `iptables` (exe) penguin differs: iptables: Failed to initialize nft: Protocol not supported  [node host: iptables: Failed to initialize nft: Function not implemented]
- `iputils` (exe) penguin differs: /bin/ping: unrecognized option: version BusyBox v1.36.1 (2026-12-14 00:43:06 UTC) multi-call binary. Usage: ping [OPTIONS] HOST Send ICMP ECHO_REQUESTs to HOST -4,-6 Force IP or IPv6 name resolution -  [node host: cap_ge
- `ipvsadm` (exe) penguin differs: modprobe: can't change directory to '/lib/modules': No such file or directory Can't initialize ipvs: Protocol not available Are you sure that IP Virtual Server is built in the kernel or as module?  [node host: Warning: I
- `kbd` (exe) penguin differs: /bin/kbd_mode: unrecognized option: version BusyBox v1.36.1 (2026-12-14 00:43:06 UTC) multi-call binary. Usage: kbd_mode [-a/k/s/u] [-C TTY] Report or set VT console keyboard mode -a Default (ASCII) -  [node host: (null)
- `libnl3` (exe) penguin differs: libnl tools version 3.12.0 Copyright (C) 2003-2010 Thomas Graf <tgraf@redhat.com> This program comes with ABSOLUTELY NO WARRANTY. This is free software, and you are welcome to redistribute it under ce  [node host: Error:
- `linux-firmware` (mod) penguin timeout: 
- `meson` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `net-tools` (exe) penguin differs: /bin/hostname: unrecognized option: version BusyBox v1.36.1 (2026-12-14 00:43:06 UTC) multi-call binary. Usage: hostname [-sidf] [HOSTNAME / -F FILE] Show or set hostname or DNS domain name -s Short -  [node host: net-to
- `nftables` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `perl-apache-logformat-compiler` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-apache-session` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-astro-suntime` (mod) penguin fail: Can't locate vars.pm in @INC (you may need to install the vars module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr/lib
- `perl-async-mergepoint` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-authen-sasl` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-b-cow` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-cache-cache` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-cgi` (mod) penguin fail: Can't locate Carp.pm in @INC (you may need to install the Carp module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr/lib
- `perl-cgi-emulate-psgi` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-cgi-fast` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-cgi-psgi` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-class-accessor-chained` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-class-container` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-class-load` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-clone` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-compress-raw-bzip2` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-compress-raw-zlib` (mod) penguin fail: Can't locate Carp.pm in @INC (you may need to install the Carp module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr/lib
- `perl-config-inifiles` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-convert-color` (mod) penguin fail: Can't locate warnings.pm in @INC (you may need to install the warnings module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-convert-uulib` (mod) penguin fail: Can't locate Carp.pm in @INC (you may need to install the Carp module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr/lib
- `perl-cpanel-json-xs` (mod) penguin fail: Can't locate Exporter.pm in @INC (you may need to install the Exporter module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-cps` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-crypt-des` (mod) penguin fail: Can't locate vars.pm in @INC (you may need to install the vars module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr/lib
- `perl-crypt-eksblowfish` (mod) penguin fail: Can't locate warnings.pm in @INC (you may need to install the warnings module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-crypt-openssl-bignum` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-crypt-openssl-random` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-crypt-openssl-rsa` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-crypt-rijndael` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-crypt-ssleay` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-crypt-urandom` (mod) penguin fail: Can't locate warnings.pm in @INC (you may need to install the warnings module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-cryptx` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-css-minifier-xs` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-css-squish` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-data-guid` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-data-optlist` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-data-page` (mod) penguin fail: Can't locate Carp.pm in @INC (you may need to install the Carp module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr/lib
- `perl-data-page-pageset` (mod) penguin fail: Can't locate Carp.pm in @INC (you may need to install the Carp module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr/lib
- `perl-data-uuid` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-datetime` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-datetime-format-mail` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-datetime-format-w3cdtf` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-datetime-locale` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-datetime-timezone` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-dbd-mysql` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-dbd-sqlite` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-dbi` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-dbix-dbschema` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-dbix-searchbuilder` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-device-serialport` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-digest-hmac` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-digest-md5` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-digest-sha1` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-encode` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-encode-hanextra` (mod) penguin fail: Can't locate Encode.pm in @INC (you may need to install the Encode module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-fcgi` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-file-remove` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-gd` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-gdgraph` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-gdtextutil` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-html-formatter` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-html-formattext-withlinks` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-html-formattext-withlinks-andtables` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-html-mason` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-html-parser` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-html-quoted` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-html-rewriteattributes` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-html-scrubber` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-html-tree` (mod) penguin fail: Can't locate warnings.pm in @INC (you may need to install the warnings module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-http-body` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-http-cookies` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-http-daemon` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-http-message` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-http-negotiate` (mod) penguin fail: Can't locate Exporter.pm in @INC (you may need to install the Exporter module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-io` (mod) penguin fail: Can't locate XSLoader.pm in @INC (you may need to install the XSLoader module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-io-socket-inet6` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-io-socket-ssl` (mod) penguin fail: Can't locate IO/Socket.pm in @INC (you may need to install the IO::Socket module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-lin
- `perl-io-tty` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-ipc-run` (mod) penguin fail: Can't locate bytes.pm in @INC (you may need to install the bytes module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr/l
- `perl-ipc-sharelite` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-javascript-minifier-xs` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-ldap` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-libwww` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-list-allutils` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-list-moreutils` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-list-moreutils-xs` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-list-utilsby` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-log-dispatch` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-lwp-protocol-https` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-lwp-useragent-determined` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-mail-authenticationresults` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-mail-dkim` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-mail-spf` (mod) penguin fail: Can't locate warnings.pm in @INC (you may need to install the warnings module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-meta` (mod) penguin fail: Can't locate warnings.pm in @INC (you may need to install the warnings module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-metrics-any` (mod) penguin fail: Can't locate warnings.pm in @INC (you may need to install the warnings module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-mime-base64` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-module-build` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-module-install` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-module-util` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-net-dns` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-net-dns-resolver-mock` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-net-dns-resolver-programmable` (mod) penguin fail: Can't locate warnings.pm in @INC (you may need to install the warnings module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-net-http` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-net-libidn` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-net-smtp-ssl` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-net-smtp-tls-butmaintained` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-net-ssleay` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-netaddr-ip` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-package-anon` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-package-deprecationmanager` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-package-stash-xs` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-params-util` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-params-validate` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-params-validationcompiler` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-path-class` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-pathtools` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-perlio-utf8_strict` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-pod-coverage-trustpod` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-pod-eventual` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-posix-strftime-compiler` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-proc-wait3` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-protocol-websocket` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-role-basic` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-scope-upper` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-server-starter` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-socket` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-socket-getaddrinfo` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-socket6` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-specio` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-sub-exporter` (mod) penguin fail: Can't locate warnings.pm in @INC (you may need to install the warnings module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-sub-identify` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-sub-name` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-super` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-syntax-keyword-try` (mod) penguin fail: Can't locate warnings.pm in @INC (you may need to install the warnings module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-sys-mmap` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-test-fork` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-test-identity` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-test-leaktrace` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-test-metrics-any` (mod) penguin fail: Can't locate warnings.pm in @INC (you may need to install the warnings module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-test-mockmodule` (mod) penguin fail: Can't locate warnings.pm in @INC (you may need to install the warnings module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-test-refcount` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-test-taint` (mod) penguin fail: Can't locate vars.pm in @INC (you may need to install the vars module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr/lib
- `perl-text-password-pronounceable` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-text-soundex` (mod) penguin fail: Can't locate Exporter.pm in @INC (you may need to install the Exporter module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-text-vfile-asdata` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-text-wikiformat` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-time-hires` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-unix-syslog` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-uri` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-variable-magic` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-want` (mod) penguin fail: Can't locate Carp.pm in @INC (you may need to install the Carp module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr/lib
- `perl-www-robotrules` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-x10` (mod) penguin fail: Can't locate Data/Dumper.pm in @INC (you may need to install the Data::Dumper module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32
- `perl-xml-parser` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-xml-rss` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-xml-simple` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-xml-xpath` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `perl-xs-parse-keyword` (mod) penguin fail: Can't locate warnings.pm in @INC (you may need to install the warnings module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux 
- `perl-yaml-libyaml` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `pinentry` (exe) penguin differs: pinentry-curses (pinentry) 1.3.2 Copyright (C) 2016 g10 Code GmbH License GPLv2+: GNU GPL version 2 or later <https://www.gnu.org/licenses/> This is free software: you are free to change and redistrib  [node host: can't 
- `po4a` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `pssh` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-alabaster` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-appdirs` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-attrs` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-babel` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-build` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-calver` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-certifi` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-chardet` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-charset-normalizer` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-click` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-coverage` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-cparser` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-dateutil` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-distlib` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-dnspython` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-docutils` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-dotenv` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-editables` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-elasticsearch` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-elementpath` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-elftools` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-execnet` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-extras` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-fastjsonschema` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-filelock` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-fixtures` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-flaky` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-flit-core` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-freezegun` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-funcsigs` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-gpep517` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-hatch-vcs` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-hatchling` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-hypothesis` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-idna` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-imagesize` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-iniconfig` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-iso8601` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-jinja2` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-lark-parser` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-lxml` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-mako` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-markdown` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-markdown-it-py` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-markupsafe` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-mdit-py-plugins` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-mdurl` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-meld3` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-mimeparse` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-mock` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-more-itertools` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-myst-parser` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-olefile` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-ordered-set` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-packaging` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-parsing` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pathspec` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pbr` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pefile` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pexpect` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pip` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-platformdirs` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pluggy` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-ply` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pretend` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-psutil` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-ptyprocess` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-py` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pygal` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pygaljs` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pygments` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pyproject-hooks` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pytest` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pytest-benchmark` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pytest-cov` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pytest-env` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pytest-forked` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pytest-mock` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pytest-rerunfailures` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pytest-timeout` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-pytest-xdist` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-python-discovery` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-requests` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-roman-numerals` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-scripttest` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-semantic-version` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-setproctitle` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-setuptools` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-setuptools-rust` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-setuptools_scm` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-six` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-snowballstemmer` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-sortedcontainers` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-sphinx` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-sphinx-copybutton` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-sphinx-issues` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-tappy` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-testpath` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-testtools` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-time-machine` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-tomli` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-tomli-w` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-trove-classifiers` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-typing-extensions` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-tz` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-urllib3` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-webencodings` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-werkzeug` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-wheel` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-xmlschema` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-yaml` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `rdiff-backup` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `run-parts` (exe) penguin differs: /bin/run-parts: unrecognized option: version BusyBox v1.36.1 (2026-12-14 00:43:06 UTC) multi-call binary. Usage: run-parts [-a ARG]... [-u UMASK] [--reverse] [--test] [--exit-on-error] [--list] DIRECT  [node host: Debian
- `scons` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `sed` (exe) penguin differs: This is not GNU sed version 4.0  [node host: sed (GNU sed) 4.10]
- `sendpage` (mod) penguin fail: Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux /usr
- `smartmontools` (exe) penguin differs: smartctl 7.5 2025-04-30 r5714 [wasm-linux-7.1.5-penguin] (local build) Copyright (C) 2002-25, Bruce Allen, Christian Franke, www.smartmontools.org smartctl comes with ABSOLUTELY NO WARRANTY. This is f  [node host: smartc
- `snmptt` (mod) penguin fail: rc=2 Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux
- `strongswan` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `supervisor` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `util-linux` (exe) penguin differs: /bin/dmesg: unrecognized option: version BusyBox v1.36.1 (2026-12-14 00:43:06 UTC) multi-call binary. Usage: dmesg [-cr] [-n LEVEL] [-s SIZE] Print or control the kernel ring buffer -c Clear ring buff  [node host: (null)
- `xcb-proto` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `xmltoman` (mod) penguin fail: rc=2 Can't locate strict.pm in @INC (you may need to install the strict module) (@INC entries checked: /usr/share/perl5/vendor_perl /usr/share/perl5 /usr/lib/perl5/vendor_perl /usr/lib/perl5/site_perl/5.44.0/wasm32-linux

### Pass in Penguin, not in walios: 20

- `ddate` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: usage: ddate [+format] [day month year]]
- `dmidecode` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: 3.7]
- `libbpf` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `libburn` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: cdrskin 1.5.8 : limited cdrecord compatibility wrapper for libburn]
- `libde265` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: libde265: unrecognized option: version]
- `libdisplay-info` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: libdisplay-info: unrecognized option: version]
- `libjpeg-turbo` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: usage: libjpeg-turbo [switches] [inputfile]]
- `libnvme` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `librtlsdr` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: librtlsdr: unrecognized option: -]
- `libspf2` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: libspf2: unrecognized option: -]
- `mini_httpd` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: usage: mini_httpd [-C configfile] [-D] [-S] [-E certfile] [-Y ciphe]
- `mt-st` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: mt-st v. 1.7]
- `mtx` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: mtx version 1.3.12]
- `musl-fts` (lib) walios fail: rc=1 hush: fork: Resource temporarily unavailable __rc=1 hush: fork: Resource temporarily unavailable
- `musl-locales` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: musl-locales: unrecognized option: version]
- `musl-obstack` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `openvpn` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: OpenVPN 2.7.9 wasm32-unknown-linux-musl [SSL (OpenSSL)] [LZO] [LZ4] [EP]
- `wipe` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: error: bad option: -]
- `yaml` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `yash` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: Yet another shell, version 2.61]

### Fail in both: 60

`abuild` `acf-core` `acf-weblog` `alpine-git-mirror-syncd` `alsa-utils` `apparmor` `arpon` `base64` `bats-core` `bmd-tools` `conntrack-tools` `cpio` `crconf` `cutter` `czmq` `darkhttpd` `datefudge` `dmvpn` `f2fs-tools` `gcompat` `gptfdisk` `help2man` `in-sync` `iproute2` `iproute2-qos` `joe` `libdrm` `libeatmydata` `libepoxy` `libwebsockets` `lua-luassert` `lua-resty-core` `lua-resty-lrucache` `lua-yaml` `mrtg` `muon` `nload` `openssh` `perl-class-mix` `perl-convert-tnef` `perl-devel-checklib` `perl-list-someutils-xs` `perl-mixin-linewise` `perl-net-rblclient` `pjproject` `poppler` `postfix-policyd-spf-perl` `py3-cairo` `py3-dbus` `py3-html5lib` `py3-py-cpuinfo` `py3-pytest-freezegun` `py3-virtualenv` `rarian` `ruby-racc` `socat` `subunit` `tk` `zip` `zmap`

## pjdfstest (tests/farm/pjdfstest.mjs)

| engine / place | ok | not ok | files | did not finish |
|---|---|---|---|---|
| penguin-fuse (coi/fuse) | 0 | 0 | 238 | 238 |
| penguin-opfs (coi/opfs) | 8584 | 189 | 238 | 0 |
| penguin-ram (coi/ram) | 8749 | 21 | 238 | 0 |
| walios-fuse (coi/fuse) | 8556 | 212 | 238 | 1 |
| walios-opfs (coi/opfs) | 8767 | 3 | 238 | 0 |
| walios-ram (coi/ram) | 8770 | 0 | 238 | 0 |

Failures Linux does not have, per run: the `pjd-*.txt` files beside this report.

