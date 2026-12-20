# walios suites: Penguin and walios run 50633268669 on d26fee8f

## Farm e2e (tests/farm/run.mjs, every package)

| engine | works / catalog | built | ran | outcomes |
|---|---|---|---|---|
| walios | 1285 / 1670 | 1364 | 1364 | pass 1285, trap 3, fail 38, differs 36, timeout 2 |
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

### Pass in Penguin, not in walios: 19

- `curl` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: curl 8.23.0 (wasm32-unknown-linux-musl) libcurl/8.23.0 OpenSSL/3.0.16 zlib]
- `dmidecode` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: 3.7]
- `libbpf` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `libburn` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: cdrskin 1.5.8 : limited cdrecord compatibility wrapper for libburn]
- `libde265` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: libde265: unrecognized option: version]
- `libdisplay-info` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: libdisplay-info: unrecognized option: version]
- `libjpeg-turbo` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: usage: libjpeg-turbo [switches] [inputfile]]
- `libnvme` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `libtool` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `mini_httpd` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: usage: mini_httpd [-C configfile] [-D] [-S] [-E certfile] [-Y ciphe]
- `mt-st` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: mt-st v. 1.7]
- `mtx` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: mtx version 1.3.12]
- `musl-fts` (lib) walios fail: rc=1 hush: fork: Resource temporarily unavailable __rc=1 hush: fork: Resource temporarily unavailable
- `musl-locales` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: musl-locales: unrecognized option: version]
- `musl-obstack` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `vulkan-loader` (lib) walios fail: rc=0 __rc=0 hush: fork: Resource temporarily unavailable
- `wipe` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: error: bad option: -]
- `x265` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: libnuma: Warning: Unable to determine max cpu (sched_getaffinity: Function]
- `yash` (exe) walios differs: hush: fork: Resource temporarily unavailable  [node host: Yet another shell, version 2.61]

### Fail in both: 60

`abuild` `acf-core` `acf-weblog` `alpine-git-mirror-syncd` `alsa-utils` `apparmor` `arpon` `base64` `bats-core` `bmd-tools` `conntrack-tools` `cpio` `crconf` `cutter` `czmq` `darkhttpd` `datefudge` `dmvpn` `f2fs-tools` `gcompat` `gptfdisk` `help2man` `in-sync` `iproute2` `iproute2-qos` `joe` `libdrm` `libeatmydata` `libepoxy` `libwebsockets` `lua-luassert` `lua-resty-core` `lua-resty-lrucache` `lua-yaml` `mrtg` `muon` `nload` `openssh` `perl-class-mix` `perl-convert-tnef` `perl-devel-checklib` `perl-list-someutils-xs` `perl-mixin-linewise` `perl-net-rblclient` `pjproject` `poppler` `postfix-policyd-spf-perl` `py3-cairo` `py3-dbus` `py3-html5lib` `py3-py-cpuinfo` `py3-pytest-freezegun` `py3-virtualenv` `rarian` `ruby-racc` `socat` `subunit` `tk` `zip` `zmap`

## pjdfstest (tests/farm/pjdfstest.mjs)

| engine / place | ok | not ok | files | did not finish |
|---|---|---|---|---|
| penguin-fuse (coi/fuse) | 8574 | 215 | 238 | 0 |
| penguin-opfs (coi/opfs) | 8767 | 3 | 238 | 0 |
| penguin-ram (coi/ram) | 8769 | 1 | 238 | 0 |
| walios-fuse (coi/fuse) | 8576 | 213 | 238 | 0 |
| walios-opfs (coi/opfs) | 8755 | 15 | 238 | 0 |
| walios-ram (coi/ram) | 8758 | 12 | 238 | 0 |

Failures Linux does not have, per run: the `pjd-*.txt` files beside this report.

## node's test/parallel (v22.23.2, 3856 tests)

| engine | pass | skip | fail | timeout | ran |
|---|---|---|---|---|---|
| walios | 1636 | 184 | 694 | 64 | 2578 |
| penguin | 2296 | 244 | 909 | 130 | 3579 |

### Pass in walios, not in Penguin: 93

- `test-child-process-advanced-serialization-largebuffer.js` penguin timeout: Terminated 
- `test-child-process-pipe-dataflow.js` penguin timeout: unexpected data from child #2: wc: standard input: Resource temporarily unavailable  Terminated 
- `test-cluster-fork-stdio.js` penguin fail: Error: write EBADF
- `test-crypto-dh-generate-keys.js` penguin timeout: Terminated 
- `test-data-url.js` penguin not run: 
- `test-dgram-send-cb-quelches-error.js` penguin timeout: Terminated 
- `test-diagnostics-channel-http.js` penguin timeout: Terminated 
- `test-diagnostics-channel-tracing-channel-has-subscribers.js` penguin not run: 
- `test-dns-default-order-ipv4.js` penguin timeout: Terminated 
- `test-dns-default-order-ipv6.js` penguin timeout: Terminated 
- `test-dns-set-default-order.js` penguin not run: 
- `test-events-listener-count-with-listener.js` penguin not run: 
- `test-fs-cp-async-preserve-timestamps-readonly-file.mjs` penguin fail: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
- `test-fs-open-no-close.js` penguin not run: 
- `test-fs-read-offset-null.js` penguin not run: 
- `test-http-buffer-sanity.js` penguin timeout: Terminated 
- `test-http-client-timeout-option.js` penguin not run: 
- `test-http-conn-reset.js` penguin fail: 521:28)     at emitListeningNT (node:net:1986:10)     at processTicksAndRejections (node:internal/process/task_queues:90:21)     at runTicks (http://127.0.0.1:43003/node/poc-bundle.js?v=nl6:13636:53) 
- `test-http-correct-hostname.js` penguin timeout: Terminated 
- `test-http-dont-set-default-headers-with-setHost.js` penguin not run: 
- `test-http-dump-req-when-res-ends.js` penguin fail:  resume_ (node:internal/streams/readable:1263:10)     at processTicksAndRejections (node:internal/process/task_queues:91:21)     at runTicks (http://127.0.0.1:34423/node/poc-bundle.js?v=nl6:13636:53) 
- `test-http-localaddress-bind-error.js` penguin fail: client got error: socket hang up
- `test-http-pipe-fs.js` penguin not run: 
- `test-http-pipeline-requests-connection-leak.js` penguin timeout: Terminated 
- `test-http-server-async-dispose.js` penguin not run: 
- `test-http-writable-true-after-close.js` penguin fail: eadersDone (http://127.0.0.1:36183/node/poc-bundle.js?v=nl6:2711:22)     at HTTPParser.execute (http://127.0.0.1:36183/node/poc-bundle.js?v=nl6:2614:47)     at socketOnData (node:_http_server:867:22) 
- `test-http2-client-promisify-connect.js` penguin not run: 
- `test-http2-compat-serverresponse-flushheaders.js` penguin not run: 
- `test-http2-max-session-memory-leak.js` penguin not run: 
- `test-http2-respond-file-error-pipe-offset.js` penguin not run: 
- `test-http2-respond-file-with-pipe.js` penguin timeout: Terminated 
- `test-http2-server-shutdown-options-errors.js` penguin not run: 
- `test-https-agent-session-eviction.js` penguin fail: Error: listen EADDRINUSE: EADDRINUSE 0.0.0.0:38455
- `test-https-expect-continue-reuse-race.js` penguin not run: 
- `test-inspect-async-hook-setup-at-inspect.js` penguin not run: 
- `test-inspector-multisession-ws.js` penguin not run: 
- `test-listen-fd-server.js` penguin not run: 
- `test-microtask-queue-run-immediate.js` penguin not run: 
- `test-net-autoselectfamily-attempt-timeout-default-value.js` penguin not run: 
- `test-net-connect-reset-before-connected.js` penguin not run: 
- `test-net-server-unref-persistent.js` penguin not run: 
- `test-net-socket-destroy-twice.js` penguin not run: 
- `test-pipe-file-to-http.js` penguin timeout: Terminated 
- `test-process-binding-util.js` penguin not run: 
- `test-process-remove-all-signal-listeners.js` penguin timeout: Terminated 
- `test-process-threadCpuUsage-worker-threads.js` penguin not run: 
- `test-readline-undefined-columns.js` penguin not run: 
- `test-repl-recoverable.js` penguin not run: 
- `test-require-enoent-dir.js` penguin not run: 
- `test-runner-custom-assertions.js` penguin not run: 
- `test-runner-v8-deserializer.mjs` penguin not run: 
- `test-runner-wait-for.js` penguin not run: 
- `test-sigint-infinite-loop.js` penguin timeout: start SIGINT infinite-loop.js Terminated 
- `test-signal-handler.js` penguin fail: process.pid: 1024 Hangup 
- `test-stdin-resume-pause.js` penguin not run: 
- `test-stream-decoder-objectmode.js` penguin not run: 
- `test-stream-pipe-event.js` penguin not run: 
- `test-stream-pipe-flow-after-unpipe.js` penguin not run: 
- `test-stream-pipeline-http2.js` penguin not run: 
- `test-stream-readable-reading-readingMore.js` penguin not run: 
- `test-stream-unshift-empty-chunk.js` penguin not run: 
- `test-stream-writable-destroy.js` penguin not run: 
- `test-stream2-compatibility.js` penguin not run: 
- `test-stream2-decode-partial.js` penguin not run: 
- `test-timers-clearImmediate-als.js` penguin not run: 
- `test-timers-unref-active.js` penguin not run: 
- `test-tls-client-destroy-soon.js` penguin not run: 
- `test-tls-delayed-attach-error.js` penguin not run: 
- `test-tls-delayed-attach.js` penguin not run: 
- `test-tls-handshake-error.js` penguin not run: 
- `test-tls-handshake-exception.js` penguin not run: 
- `test-tls-junk-closes-server.js` penguin not run: 
- `test-tls-request-timeout.js` penguin not run: 
- `test-tls-snicallback-error.js` penguin not run: 
- `test-tls-wrap-econnreset-pipe.js` penguin fail: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
- `test-tls-write-error.js` penguin not run: 
- `test-tls-writewrap-leak.js` penguin not run: 
- `test-tty-backwards-api.js` penguin not run: 
- `test-util-styletext.js` penguin not run: 
- `test-vfs.js` penguin not run: 
- `test-webcrypto-webidl.js` penguin not run: 
- `test-whatwg-events-event-constructors.js` penguin not run: 
- `test-whatwg-url-custom-global.js` penguin not run: 
- `test-whatwg-webstreams-adapters-to-streamreadable.js` penguin not run: 
- `test-whatwg-webstreams-adapters-to-streamwritable.js` penguin not run: 
- `test-worker-exit-event-error.js` penguin not run: 
- `test-worker-init-failure.js` penguin not run: 
- `test-worker-messaging-errors-invalid.js` penguin not run: 
- `test-worker-stack-overflow.js` penguin not run: 
- `test-worker-terminate-null-handler.js` penguin not run: 
- `test-zlib-brotli-from-string.js` penguin not run: 
- `test-zlib-sync-no-event.js` penguin not run: 
- `test-zlib-zstd-dictionary.js` penguin not run: 

### Pass in Penguin, not in walios: 813

- `test-child-process-exec-any-shells-windows.js` walios not run: 
- `test-child-process-exec-env.js` walios not run: 
- `test-child-process-spawnsync-kill-signal.js` walios fail: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
- `test-common-countdown.js` walios not run: 
- `test-console-self-assign.js` walios not run: 
- `test-crypto-certificate.js` walios not run: 
- `test-crypto-classes.js` walios not run: 
- `test-crypto-dh-odd-key.js` walios not run: 
- `test-crypto-getcipherinfo.js` walios not run: 
- `test-crypto-keygen-async-dsa.js` walios not run: 
- `test-crypto-keygen-async-elliptic-curve-jwk-ec.js` walios not run: 
- `test-crypto-keygen-eddsa.js` walios not run: 
- `test-crypto-keygen-missing-oid.js` walios not run: 
- `test-crypto-keygen-rsa-pss.js` walios not run: 
- `test-crypto-keygen-sync.js` walios not run: 
- `test-crypto-padding-aes256.js` walios not run: 
- `test-crypto-padding.js` walios not run: 
- `test-crypto-prime.js` walios not run: 
- `test-crypto-update-encoding.js` walios not run: 
- `test-debugger-auto-resume.mjs` walios not run: 
- `test-dgram-bind-error-repeat.js` walios not run: 
- `test-dgram-close-during-bind.js` walios not run: 
- `test-dgram-cluster-close-in-listening.js` walios not run: 
- `test-dgram-connect-send-callback-buffer.js` walios not run: 
- `test-dgram-createSocket-type.js` walios not run: 
- `test-dgram-msgsize.js` walios not run: 
- `test-dgram-recv-error.js` walios not run: 
- `test-dgram-send-callback-multi-buffer-empty-address.js` walios not run: 
- `test-dgram-send-callback-multi-buffer.js` walios not run: 
- `test-dgram-udp4.js` walios not run: 
- `test-diagnostics-channel-bind-store.js` walios not run: 
- `test-diagnostics-channel-http2-client-stream-body-multiple-buffers-and-strings.js` walios not run: 
- `test-diagnostics-channel-http2-client-stream-body-multiple-buffers.js` walios not run: 
- `test-diagnostics-channel-http2-client-stream-body-single-string.js` walios not run: 
- `test-diagnostics-channel-http2-client-stream-created.js` walios not run: 
- `test-diagnostics-channel-http2-client-stream-error.js` walios not run: 
- `test-diagnostics-channel-http2-client-stream-start.js` walios not run: 
- `test-diagnostics-channel-http2-server-stream-finish.js` walios not run: 
- `test-diagnostics-channel-object-channel-pub-sub.js` walios not run: 
- `test-diagnostics-channel-pub-sub.js` walios not run: 
- `test-diagnostics-channel-tracing-channel-callback-run-stores.js` walios not run: 
- `test-diagnostics-channel-tracing-channel-promise.js` walios not run: 
- `test-dns-promises-exists.js` walios not run: 
- `test-dns-setservers-type-check.js` walios not run: 
- `test-domain-ee-error-listener.js` walios not run: 
- `test-domain-run.js` walios not run: 
- `test-double-tls-client.js` walios not run: 
- `test-dsa-fips-invalid-key.js` walios not run: 
- `test-errors-systemerror-stackTraceLimit-deleted.js` walios not run: 
- `test-eval-strict-referenceerror.js` walios not run: 
- `test-event-emitter-add-listeners.js` walios not run: 
- `test-event-emitter-error-monitor.js` walios not run: 
- `test-event-emitter-errors.js` walios not run: 
- `test-event-emitter-invalid-listener.js` walios not run: 
- `test-event-emitter-max-listeners-warning.js` walios not run: 
- `test-event-emitter-method-names.js` walios not run: 
- `test-event-emitter-remove-listeners.js` walios not run: 
- `test-events-getmaxlisteners.js` walios not run: 
- `test-file-write-stream.js` walios not run: 
- `test-file-write-stream4.js` walios not run: 
- `test-freelist.js` walios not run: 
- `test-fs-buffertype-writesync.js` walios not run: 
- `test-fs-chown-negative-one.js` walios not run: 
- `test-fs-copyfile-respect-permissions.js` walios not run: 
- `test-fs-cp-async-async-filter-function.mjs` walios not run: 
- `test-fs-cp-async-dir-exists-error-on-exist.mjs` walios not run: 
- `test-fs-cp-async-error-on-exist.mjs` walios not run: 
- `test-fs-cp-async-no-recursive.mjs` walios not run: 
- `test-fs-cp-async-preserve-timestamps.mjs` walios fail: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
- `test-fs-cp-async-symlink-over-file.mjs` walios not run: 
- `test-fs-cp-promises-invalid-mode.mjs` walios not run: 
- `test-fs-cp-sync-copy-file-to-directory-error.mjs` walios not run: 
- `test-fs-cp-sync-dereference-directory.mjs` walios not run: 
- `test-fs-cp-sync-dereference-twice.mjs` walios not run: 
- `test-fs-cp-sync-dereference.js` walios not run: 
- `test-fs-cp-sync-mode-flags.mjs` walios not run: 
- `test-fs-cp-sync-preserve-timestamps-readonly.mjs` walios not run: 
- `test-fs-cp-sync-src-dest-identical-error.mjs` walios not run: 
- `test-fs-cp-sync-verbatim-symlinks-true.mjs` walios not run: 
- `test-fs-exists.js` walios not run: 
- `test-fs-existssync-false.js` walios not run: 
- `test-fs-internal-assertencoding.js` walios not run: 
- `test-fs-make-callback.js` walios not run: 
- `test-fs-makeStatsCallback.js` walios not run: 
- `test-fs-mkdir-recursive-eaccess.js` walios not run: 
- `test-fs-open-flags.js` walios not run: 
- `test-fs-promises-file-handle-writeFile.js` walios not run: 
- `test-fs-promises-readfile.js` walios fail: Error: ENOENT: open '/proc/sys/kernel/hostname'
- `test-fs-promises-writefile-typedarray.js` walios not run: 
- `test-fs-promises-writefile.js` walios not run: 
- `test-fs-promisified.js` walios not run: 
- `test-fs-read-file-sync-hostname.js` walios fail: Error: ENOENT: open '/proc/sys/kernel/hostname'
- `test-fs-read-promises-optional-params.js` walios not run: 
- `test-fs-read-stream-concurrent-reads.js` walios not run: 
- `test-fs-read-stream-fd.js` walios not run: 
- `test-fs-read-stream-inherit.js` walios not run: 
- `test-fs-read-stream.js` walios not run: 
- `test-fs-read-zero-length.js` walios not run: 
- `test-fs-readfile-zero-byte-liar.js` walios not run: 
- `test-fs-readv-promises.js` walios not run: 
- `test-fs-readv-sync.js` walios not run: 
- `test-fs-rename-type-check.js` walios not run: 
- `test-fs-rmdir-recursive-throws-on-file.js` walios not run: 
- `test-fs-rmdir-recursive-warns-on-file.js` walios not run: 
- `test-fs-rmdir-recursive.js` walios not run: 
- `test-fs-stream-construct-compat-error-write.js` walios not run: 
- `test-fs-symlink-buffer-path.js` walios not run: 
- `test-fs-symlink-longpath.js` walios not run: 
- `test-fs-sync-fd-leak.js` walios not run: 
- `test-fs-syncwritestream.js` walios not run: 
- `test-fs-truncate-fd.js` walios not run: 
- `test-fs-unlink-type-check.js` walios not run: 
- `test-fs-util-validateoffsetlength.js` walios not run: 
- `test-fs-utimes-y2K38.js` walios not run: 
- `test-fs-watch-recursive-linux-parallel-remove.js` walios not run: 
- `test-fs-write-reuse-callback.js` walios not run: 
- `test-fs-write-stream-eagain.mjs` walios not run: 
- `test-fs-write-stream-err.js` walios not run: 
- `test-fs-write-sync-optional-params.js` walios not run: 
- `test-fs-writestream-open-write.js` walios not run: 
- `test-h2-large-header-cause-client-to-hangup.js` walios not run: 
- `test-heap-prof-dir-absolute.js` walios not run: 
- `test-heap-prof-dir-relative.js` walios not run: 
- `test-http-1.0-keep-alive.js` walios not run: 
- `test-http-agent-abort-controller.js` walios not run: 
- `test-http-agent-false.js` walios not run: 
- `test-http-agent-getname.js` walios not run: 
- `test-http-agent-keepalive.js` walios fail: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
- `test-http-agent-maxtotalsockets.js` walios not run: 
- `test-http-agent-no-protocol.js` walios not run: 
- `test-http-agent-null.js` walios not run: 
- `test-http-agent-timeout.js` walios not run: 
- `test-http-agent-uninitialized.js` walios not run: 
- `test-http-agent.js` walios not run: 
- `test-http-client-abort-destroy.js` walios not run: 
- `test-http-client-abort-keep-alive-queued-unix-socket.js` walios not run: 
- `test-http-client-abort-response-event.js` walios not run: 
- `test-http-client-abort-unix-socket.js` walios not run: 
- `test-http-client-abort3.js` walios not run: 
- `test-http-client-agent-end-close-event.js` walios not run: 
- `test-http-client-agent.js` walios not run: 
- `test-http-client-close-event.js` walios not run: 
- `test-http-client-finished.js` walios not run: 
- `test-http-client-headers-array.js` walios not run: 
- `test-http-client-invalid-path.js` walios not run: 
- `test-http-client-keep-alive-hint.js` walios not run: 
- `test-http-client-readable.js` walios not run: 
- `test-http-client-response-domain.js` walios not run: 
- `test-http-client-timeout-option-listeners.js` walios not run: 
- `test-http-client-upload-buf.js` walios not run: 
- `test-http-common.js` walios not run: 
- `test-http-createConnection.js` walios not run: 
- `test-http-default-encoding.js` walios not run: 
- `test-http-early-hints.js` walios not run: 
- `test-http-expect-continue.js` walios not run: 
- `test-http-extra-response.js` walios not run: 
- `test-http-flush-headers.js` walios not run: 
- `test-http-get-pipeline-problem.js` walios not run: 
- `test-http-head-response-has-no-body-end-implicit-headers.js` walios not run: 
- `test-http-hex-write.js` walios not run: 
- `test-http-incoming-message-options.js` walios not run: 
- `test-http-insecure-parser.js` walios not run: 
- `test-http-keep-alive-empty-line.mjs` walios not run: 
- `test-http-keep-alive-max-requests.js` walios not run: 
- `test-http-keep-alive-pipeline-max-requests.js` walios not run: 
- `test-http-keep-alive.js` walios not run: 
- `test-http-keepalive-free.js` walios not run: 
- `test-http-keepalive-override.js` walios not run: 
- `test-http-missing-header-separator-lf.js` walios not run: 
- `test-http-no-content-length.js` walios not run: 
- `test-http-nodelay.js` walios not run: 
- `test-http-outgoing-buffer.js` walios not run: 
- `test-http-outgoing-end-cork.js` walios not run: 
- `test-http-outgoing-finish-writable.js` walios not run: 
- `test-http-outgoing-finish.js` walios not run: 
- `test-http-outgoing-first-chunk-singlebyte-encoding.js` walios not run: 
- `test-http-outgoing-message-write-callback.js` walios not run: 
- `test-http-outgoing-properties.js` walios not run: 
- `test-http-outgoing-proto.js` walios not run: 
- `test-http-parser-free.js` walios not run: 
- `test-http-parser-lazy-loaded.js` walios not run: 
- `test-http-pause.js` walios not run: 
- `test-http-proxy.js` walios not run: 
- `test-http-request-dont-override-options.js` walios not run: 
- `test-http-request-large-payload.js` walios not run: 
- `test-http-request-smuggling-content-length.js` walios not run: 
- `test-http-response-no-headers.js` walios not run: 
- `test-http-response-remove-header-after-sent.js` walios not run: 
- `test-http-response-splitting.js` walios not run: 
- `test-http-response-writehead-returns-this.js` walios not run: 
- `test-http-server-close-idle-wait-response.js` walios not run: 
- `test-http-server-de-chunked-trailer.js` walios not run: 
- `test-http-server-headers-timeout-pipelining.js` walios not run: 
- `test-http-server-keep-alive-defaults.js` walios not run: 
- `test-http-server-multiheaders.js` walios not run: 
- `test-http-server-options-incoming-message.js` walios not run: 
- `test-http-server-request-timeout-interrupted-headers.js` walios not run: 
- `test-http-server-request-timeout-pipelining.js` walios not run: 
- `test-http-server-write-after-end.js` walios not run: 
- `test-http-set-timeout-server.js` walios not run: 
- `test-http-set-timeout.js` walios not run: 
- `test-http-status-message.js` walios not run: 
- `test-http-status-reason-invalid-chars.js` walios not run: 
- `test-http-sync-write-error-during-continue.js` walios not run: 
- `test-http-timeout-client-warning.js` walios not run: 
- `test-http-upgrade-server-callback.js` walios fail: ProcExit { code: 0, __waliosProcExit: true }  Node.js v22.23.2 
- `test-http-url.parse-basic.js` walios not run: 
- `test-http-url.parse-only-support-http-https-protocol.js` walios not run: 
- `test-http-url.parse-path.js` walios not run: 
- `test-http-wget.js` walios not run: 
- `test-http-write-empty-string.js` walios not run: 
- `test-http-write-head-2.js` walios not run: 
- `test-http-write-head.js` walios not run: 
- `test-http2-alpn.js` walios not run: 
- `test-http2-altsvc.js` walios not run: 
- `test-http2-cancel-while-client-reading.js` walios not run: 
- `test-http2-capture-rejection.js` walios not run: 
- `test-http2-clean-output.js` walios not run: 
- `test-http2-client-connection-tunnelling.js` walios not run: 
- `test-http2-client-destroy.js` walios timeout: Terminated 
- `test-http2-client-priority-before-connect.js` walios not run: 
- `test-http2-client-request-options-errors.js` walios timeout: Terminated 
- `test-http2-client-set-priority.js` walios not run: 
- `test-http2-client-setLocalWindowSize.js` walios timeout: Terminated 
- `test-http2-client-setNextStreamID-errors.js` walios timeout: Terminated 
- `test-http2-client-stream-destroy-before-connect.js` walios timeout: Terminated 
- `test-http2-client-upload.js` walios not run: 
- `test-http2-compat-errors.js` walios not run: 
- `test-http2-compat-expect-handling.js` walios not run: 
- `test-http2-compat-serverrequest-trailers.js` walios not run: 
- `test-http2-compat-serverresponse-close.js` walios not run: 
- `test-http2-compat-serverresponse-destroy.js` walios not run: 
- `test-http2-compat-serverresponse-end.js` walios not run: 
- `test-http2-compat-serverresponse-headers.js` walios not run: 
- `test-http2-compat-serverresponse-statusmessage-property-set.js` walios not run: 
- `test-http2-compat-serverresponse-writehead-array.js` walios not run: 
- `test-http2-compat-serverresponse.js` walios not run: 
- `test-http2-compat-short-stream-client-server.js` walios not run: 
- `test-http2-compat-socket.js` walios fail: AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value:
- `test-http2-compat-write-early-hints-invalid-argument-type.js` walios not run: 
- `test-http2-compat-write-early-hints-invalid-argument-value.js` walios not run: 
- `test-http2-compat-write-early-hints.js` walios not run: 
- `test-http2-connect-method-extended.js` walios not run: 
- `test-http2-connect-options.js` walios not run: 
- `test-http2-connect-tls-with-delay.js` walios not run: 
- `test-http2-connect.js` walios timeout: Terminated 
- `test-http2-create-client-secure-session.js` walios not run: 
- `test-http2-destroy-after-write.js` walios not run: 
- `test-http2-dont-override.js` walios not run: 
- `test-http2-generic-streams.js` walios not run: 
- `test-http2-https-fallback.js` walios not run: 
- `test-http2-info-headers-errors.js` walios not run: 
- `test-http2-info-headers.js` walios not run: 
- `test-http2-ip-address-host.js` walios not run: 
- `test-http2-large-write-close.js` walios not run: 
- `test-http2-large-write-destroy.js` walios not run: 
- `test-http2-large-write-multiple-requests.js` walios not run: 
- `test-http2-max-settings.js` walios not run: 
- `test-http2-multi-content-length.js` walios not run: 
- `test-http2-multistream-destroy-on-read-tls.js` walios not run: 
- `test-http2-no-wanttrailers-listener.js` walios not run: 
- `test-http2-onping.js` walios not run: 
- `test-http2-options-max-reserved-streams.js` walios not run: 
- `test-http2-origin-set-max-size.mjs` walios not run: 
- `test-http2-padding-aligned.js` walios not run: 
- `test-http2-pipe.js` walios not run: 
- `test-http2-premature-close.js` walios not run: 
- `test-http2-removed-header-stays-removed.js` walios not run: 
- `test-http2-request-remove-connect-listener.js` walios not run: 
- `test-http2-request-response-proto.js` walios not run: 
- `test-http2-res-corked.js` walios not run: 
- `test-http2-respond-file-compat.js` walios not run: 
- `test-http2-respond-file-fd-range.js` walios not run: 
- `test-http2-respond-with-fd-errors.js` walios not run: 
- `test-http2-serve-file.js` walios not run: 
- `test-http2-server-errors.js` walios not run: 
- `test-http2-server-rfc-9113-server.js` walios not run: 
- `test-http2-server-rst-stream.js` walios not run: 
- `test-http2-server-session-destroy.js` walios not run: 
- `test-http2-server-sessionerror.js` walios not run: 
- `test-http2-server-settimeout-no-callback.js` walios not run: 
- `test-http2-server-startup.js` walios not run: 
- `test-http2-server-unknown-protocol.js` walios not run: 
- `test-http2-session-settings.js` walios not run: 
- `test-http2-session-timeout.js` walios not run: 
- `test-http2-session-unref.js` walios not run: 
- `test-http2-socket-close.js` walios not run: 
- `test-http2-socket-proxy-handler-for-has.js` walios not run: 
- `test-http2-socket-proxy.js` walios not run: 
- `test-http2-stream-destroy-event-order.js` walios not run: 
- `test-http2-timeouts.js` walios not run: 
- `test-http2-tls-disconnect.js` walios not run: 
- `test-http2-too-many-streams.js` walios not run: 
- `test-http2-util-headers-list.js` walios not run: 
- `test-http2-util-update-options-buffer.js` walios not run: 
- `test-http2-write-finishes-after-stream-destroy.js` walios not run: 
- `test-http2-zero-length-write.js` walios not run: 
- `test-https-agent-abort-controller.js` walios timeout: Terminated 
- `test-https-agent-create-connection.js` walios not run: 
- `test-https-agent-disable-session-reuse.js` walios not run: 
- `test-https-agent-getname.js` walios not run: 
- `test-https-agent-session-reuse.js` walios not run: 
- `test-https-agent-sni.js` walios not run: 
- `test-https-agent-sockets-leak.js` walios not run: 
- `test-https-client-override-global-agent.js` walios not run: 
- `test-https-drain.js` walios not run: 
- `test-https-host-headers.js` walios not run: 
- `test-https-insecure-parse-per-stream.js` walios not run: 
- `test-https-keep-alive-drop-requests.js` walios not run: 
- `test-https-max-header-size-per-stream.js` walios not run: 
- `test-https-pfx.js` walios not run: 
- `test-https-request-arguments.js` walios not run: 
- `test-https-selfsigned-no-keycertsign-no-crash.js` walios not run: 
- `test-https-server-headers-timeout.js` walios not run: 
- `test-https-server-options-incoming-message.js` walios not run: 
- `test-https-server-options-server-response.js` walios not run: 
- `test-https-strict.js` walios not run: 
- `test-https-timeout-server-2.js` walios not run: 
- `test-https-timeout-server.js` walios not run: 
- `test-https-timeout.js` walios not run: 
- `test-inspector-async-call-stack.js` walios not run: 
- `test-inspector-break-when-eval.js` walios not run: 
- `test-inspector-contexts.js` walios not run: 
- `test-inspector-debug-end.js` walios not run: 
- `test-inspector-has-inspector-false.js` walios not run: 
- `test-inspector-heapdump.js` walios not run: 
- `test-inspector-host-warning.js` walios not run: 
- `test-inspector-inspect-brk-node.js` walios not run: 
- `test-inspector-module.js` walios not run: 
- `test-inspector-network-data-received.js` walios not run: 
- `test-inspector-network-data-sent.js` walios not run: 
- `test-inspector-network-http.js` walios not run: 
- `test-inspector-open.js` walios not run: 
- `test-inspector-port-zero-cluster.js` walios not run: 
- `test-inspector-port-zero.js` walios not run: 
- `test-inspector-runtime-evaluate-with-timeout.js` walios not run: 
- `test-inspector-scriptparsed-context.js` walios not run: 
- `test-inspector-stop-profile-after-done.js` walios not run: 
- `test-inspector-stops-no-file.js` walios not run: 
- `test-inspector-tracing-domain.js` walios not run: 
- `test-inspector-vm-global-accessors-sideeffects.js` walios not run: 
- `test-inspector-wait-for-connection.js` walios not run: 
- `test-inspector-workers-flat-list.js` walios not run: 
- `test-internal-fs-syncwritestream.js` walios not run: 
- `test-internal-module-require.js` walios not run: 
- `test-internal-process-binding.js` walios not run: 
- `test-internal-socket-list-send.js` walios not run: 
- `test-internal-util-normalizeencoding.js` walios not run: 
- `test-internal-util-objects.js` walios not run: 
- `test-intl.js` walios not run: 
- `test-js-stream-call-properties.js` walios not run: 
- `test-math-random.js` walios not run: 
- `test-mime-api.js` walios not run: 
- `test-module-builtin.js` walios not run: 
- `test-module-cache.js` walios not run: 
- `test-module-circular-symlinks.js` walios not run: 
- `test-module-globalpaths-nodepath.js` walios not run: 
- `test-module-nodemodulepaths.js` walios not run: 
- `test-module-parent-deprecation.js` walios not run: 
- `test-module-parent-setter-deprecation.js` walios not run: 
- `test-module-setsourcemapssupport.js` walios not run: 
- `test-module-stat.js` walios not run: 
- `test-module-strip-types.js` walios not run: 
- `test-module-symlinked-peer-modules.js` walios not run: 
- `test-net-allow-half-open.js` walios not run: 
- `test-net-better-error-messages-listen-path.js` walios not run: 
- `test-net-client-bind-twice.js` walios fail: AssertionError [ERR_ASSERTION]: function should not have been called at /nt/test/parallel/test-net-client-bind-twice.js:20
- `test-net-connect-call-socket-connect.js` walios not run: 
- `test-net-connect-nodelay.js` walios not run: 
- `test-net-connect-options-invalid.js` walios not run: 
- `test-net-connect-options-ipv6.js` walios not run: 
- `test-net-connect-paused-connection.js` walios not run: 
- `test-net-deprecated-setsimultaneousaccepts.js` walios not run: 
- `test-net-dns-custom-lookup.js` walios not run: 
- `test-net-dns-lookup-skip.js` walios not run: 
- `test-net-end-destroyed.js` walios not run: 
- `test-net-isip.js` walios not run: 
- `test-net-large-string.js` walios not run: 
- `test-net-listen-after-destroying-stdin.js` walios not run: 
- `test-net-listen-close-server-callback-is-not-function.js` walios not run: 
- `test-net-listen-close-server.js` walios not run: 
- `test-net-listen-fd0.js` walios not run: 
- `test-net-listen-handle-in-cluster-2.js` walios not run: 
- `test-net-local-address-port.js` walios not run: 
- `test-net-persistent-keepalive.js` walios not run: 
- `test-net-persistent-ref-unref.js` walios not run: 
- `test-net-remote-address-port.js` walios not run: 
- `test-net-remote-address.js` walios not run: 
- `test-net-server-async-dispose.mjs` walios not run: 
- `test-net-server-close.js` walios not run: 
- `test-net-server-drop-connections.js` walios not run: 
- `test-net-server-keepalive.js` walios not run: 
- `test-net-server-listen-remove-callback.js` walios not run: 
- `test-net-server-max-connections-close-makes-more-available.js` walios not run: 
- `test-net-server-max-connections.js` walios not run: 
- `test-net-server-nodelay.js` walios not run: 
- `test-net-server-options.js` walios not run: 
- `test-net-settimeout.js` walios not run: 
- `test-net-socket-end-callback.js` walios not run: 
- `test-net-socket-no-halfopen-enforcer.js` walios not run: 
- `test-net-socket-ready-without-cb.js` walios not run: 
- `test-net-socket-setnodelay.js` walios not run: 
- `test-net-socket-write-after-close.js` walios not run: 
- `test-net-socket-write-error.js` walios not run: 
- `test-net-sync-cork.js` walios not run: 
- `test-net-write-arguments.js` walios not run: 
- `test-net-write-cb-on-destroy-before-connect.js` walios not run: 
- `test-net-write-connect-write.js` walios not run: 
- `test-next-tick-errors.js` walios not run: 
- `test-next-tick-fixed-queue-regression.js` walios not run: 
- `test-next-tick-intentional-starvation.js` walios not run: 
- `test-next-tick-ordering.js` walios not run: 
- `test-nodeeventtarget.js` walios not run: 
- `test-path-basename.js` walios not run: 
- `test-path-extname.js` walios not run: 
- `test-path-posix-relative-on-windows.js` walios not run: 
- `test-path-resolve.js` walios not run: 
- `test-path-win32-exists.js` walios not run: 
- `test-path-win32-normalize-device-names.js` walios not run: 
- `test-performance-function-async.js` walios not run: 
- `test-performance-measure.js` walios not run: 
- `test-performance-resourcetimingbufferfull.js` walios not run: 
- `test-performanceobserver.js` walios not run: 
- `test-permission-fs-filehandle-utimes.js` walios not run: 
- `test-permission-fs-windows-path.js` walios not run: 
- `test-permission-inspector.js` walios not run: 
- `test-pipe-abstract-socket.js` walios not run: 
- `test-pipe-return-val.js` walios not run: 
- `test-pipe-stream.js` walios not run: 
- `test-pipe-unref.js` walios not run: 
- `test-pipe-writev.js` walios not run: 
- `test-priority-queue.js` walios not run: 
- `test-process-config.js` walios not run: 
- `test-process-constants-noatime.js` walios not run: 
- `test-process-default.js` walios not run: 
- `test-process-domain-segfault.js` walios not run: 
- `test-process-emit.js` walios not run: 
- `test-process-env-windows-error-reset.js` walios not run: 
- `test-process-execve-worker-threads.js` walios not run: 
- `test-process-exit-recursive.js` walios not run: 
- `test-process-exit.js` walios not run: 
- `test-process-hrtime-bigint.js` walios not run: 
- `test-process-hrtime.js` walios not run: 
- `test-process-kill-null.js` walios not run: 
- `test-process-kill-pid.js` walios not run: 
- `test-process-really-exit.js` walios not run: 
- `test-process-ref-unref.js` walios not run: 
- `test-process-setsourcemapsenabled.js` walios not run: 
- `test-process-umask-mask.js` walios not run: 
- `test-process-umask.js` walios not run: 
- `test-process-uptime.js` walios not run: 
- `test-promise-unhandled-error-with-reading-file.js` walios not run: 
- `test-promise-unhandled-silent-no-hook.js` walios not run: 
- `test-promise-unhandled-throw-handler.js` walios not run: 
- `test-querystring.js` walios not run: 
- `test-quic-internal-endpoint-listen-defaults.js` walios not run: 
- `test-quic-internal-setcallbacks.js` walios not run: 
- `test-readable-from-iterator-closing.js` walios not run: 
- `test-readable-from.js` walios not run: 
- `test-readline-carriage-return-between-chunks.js` walios not run: 
- `test-readline-csi.js` walios not run: 
- `test-readline-emit-keypress-events.js` walios not run: 
- `test-readline-interface.js` walios not run: 
- `test-readline-keys.js` walios not run: 
- `test-readline-position.js` walios not run: 
- `test-readline-promises-csi.mjs` walios not run: 
- `test-readline-promises-interface.js` walios not run: 
- `test-ref-unref-return.js` walios not run: 
- `test-regression-object-prototype.js` walios not run: 
- `test-repl-autolibs.js` walios not run: 
- `test-repl-definecommand.js` walios not run: 
- `test-repl-editor.js` walios not run: 
- `test-repl-envvars.js` walios not run: 
- `test-repl-let-process.js` walios not run: 
- `test-repl-load-multiline-no-trailing-newline.js` walios not run: 
- `test-repl-load-multiline.js` walios not run: 
- `test-repl-permission-model.js` walios not run: 
- `test-repl-preprocess-top-level-await.js` walios not run: 
- `test-repl-preview.js` walios not run: 
- `test-repl-require.js` walios not run: 
- `test-repl-setprompt.js` walios not run: 
- `test-repl-syntax-error-handling.js` walios not run: 
- `test-repl-tab-complete-no-warn.js` walios not run: 
- `test-repl-tab-complete-on-editor-mode.js` walios not run: 
- `test-repl-tab.js` walios not run: 
- `test-repl-throw-null-or-undefined.js` walios not run: 
- `test-require-dot.js` walios not run: 
- `test-require-extensions-main.js` walios not run: 
- `test-require-extensions-same-filename-as-dir-trailing-slash.js` walios not run: 
- `test-require-extensions-same-filename-as-dir.js` walios not run: 
- `test-require-invalid-main-no-exports.js` walios not run: 
- `test-require-node-prefix.js` walios not run: 
- `test-require-nul.js` walios not run: 
- `test-require-process.js` walios not run: 
- `test-require-resolve-invalid-paths.js` walios not run: 
- `test-require-unicode.js` walios not run: 
- `test-resource-usage.js` walios not run: 
- `test-runner-aliases.js` walios not run: 
- `test-runner-coverage-source-map.js` walios not run: 
- `test-runner-enable-source-maps-issue.js` walios not run: 
- `test-runner-force-exit-flush.js` walios not run: 
- `test-runner-misc.js` walios not run: 
- `test-runner-mocking.js` walios not run: 
- `test-runner-root-after-with-refed-handles.js` walios not run: 
- `test-runner-root-duration.js` walios not run: 
- `test-runner-snapshot-file-tests.js` walios not run: 
- `test-runner-source-maps-invalid-json.js` walios not run: 
- `test-runner-string-to-regexp.js` walios not run: 
- `test-runner-subtest-after-hook.js` walios not run: 
- `test-set-process-debug-port.js` walios not run: 
- `test-signal-handler-remove-on-exit.js` walios not run: 
- `test-snapshot-console.js` walios not run: 
- `test-socket-options-invalid.js` walios not run: 
- `test-socket-write-after-fin-error.js` walios not run: 
- `test-sqlite-aggregate-function.mjs` walios not run: 
- `test-sqlite-named-parameters.js` walios not run: 
- `test-sqlite-session.js` walios not run: 
- `test-sqlite-statement-sync.js` walios not run: 
- `test-sqlite-timeout.js` walios not run: 
- `test-stdin-from-file-spawn.js` walios not run: 
- `test-stdin-from-file.js` walios not run: 
- `test-stdin-hang.js` walios not run: 
- `test-stdin-pipe-large.js` walios not run: 
- `test-stdio-pipe-access.js` walios not run: 
- `test-stdio-pipe-redirect.js` walios not run: 
- `test-stdio-pipe-stderr.js` walios not run: 
- `test-stdout-pipeline-destroy.js` walios not run: 
- `test-stdout-stderr-reading.js` walios not run: 
- `test-stdout-stderr-write.js` walios not run: 
- `test-stdout-to-file.js` walios not run: 
- `test-stream-auto-destroy.js` walios not run: 
- `test-stream-await-drain-writers-in-synchronously-recursion-write.js` walios not run: 
- `test-stream-backpressure.js` walios not run: 
- `test-stream-base-prototype-accessors-enumerability.js` walios not run: 
- `test-stream-big-push.js` walios not run: 
- `test-stream-compose.js` walios not run: 
- `test-stream-destroy-event-order.js` walios not run: 
- `test-stream-duplex-readable-end.js` walios not run: 
- `test-stream-duplex.js` walios not run: 
- `test-stream-end-paused.js` walios not run: 
- `test-stream-err-multiple-callback-construction.js` walios not run: 
- `test-stream-event-names.js` walios not run: 
- `test-stream-inheritance.js` walios not run: 
- `test-stream-ispaused.js` walios not run: 
- `test-stream-iterator-helpers-test262-tests.mjs` walios not run: 
- `test-stream-pipe-after-end.js` walios not run: 
- `test-stream-pipe-await-drain-manual-resume.js` walios not run: 
- `test-stream-pipe-await-drain-push-while-write.js` walios not run: 
- `test-stream-pipe-await-drain.js` walios not run: 
- `test-stream-pipe-cleanup-pause.js` walios not run: 
- `test-stream-pipe-flow.js` walios not run: 
- `test-stream-pipe-manual-resume.js` walios not run: 
- `test-stream-pipeline-async-iterator.js` walios not run: 
- `test-stream-pipeline-process.js` walios not run: 
- `test-stream-pipeline-uncaught.js` walios not run: 
- `test-stream-pipeline-with-empty-string.js` walios not run: 
- `test-stream-promises.js` walios not run: 
- `test-stream-readable-aborted.js` walios not run: 
- `test-stream-readable-add-chunk-during-data.js` walios not run: 
- `test-stream-readable-constructor-set-methods.js` walios not run: 
- `test-stream-readable-emit-readable-short-stream.js` walios not run: 
- `test-stream-readable-emittedReadable.js` walios not run: 
- `test-stream-readable-end-destroyed.js` walios not run: 
- `test-stream-readable-error-end.js` walios not run: 
- `test-stream-readable-hwm-0-async.js` walios not run: 
- `test-stream-readable-infinite-read.js` walios not run: 
- `test-stream-readable-readable-then-resume.js` walios not run: 
- `test-stream-readable-setEncoding-null.js` walios not run: 
- `test-stream-readable-strategy-option.js` walios not run: 
- `test-stream-readable-unshift.js` walios not run: 
- `test-stream-some-find-every.mjs` walios not run: 
- `test-stream-transform-final-sync.js` walios not run: 
- `test-stream-transform-final.js` walios not run: 
- `test-stream-transform-hwm0.js` walios not run: 
- `test-stream-transform-objectmode-falsey-value.js` walios not run: 
- `test-stream-unshift-read-race.js` walios not run: 
- `test-stream-wrap-encoding.js` walios not run: 
- `test-stream-wrap.js` walios not run: 
- `test-stream-writable-aborted.js` walios not run: 
- `test-stream-writable-constructor-set-methods.js` walios not run: 
- `test-stream-writable-end-multiple.js` walios not run: 
- `test-stream-writable-ended-state.js` walios not run: 
- `test-stream-writable-final-async.js` walios not run: 
- `test-stream-writable-final-destroy.js` walios not run: 
- `test-stream-writable-invalid-chunk.js` walios not run: 
- `test-stream-writable-needdrain-state.js` walios not run: 
- `test-stream-writable-null.js` walios not run: 
- `test-stream-writable-properties.js` walios not run: 
- `test-stream-writable-write-cb-twice.js` walios not run: 
- `test-stream-writable-write-error.js` walios not run: 
- `test-stream-writable-write-writev-finish.js` walios not run: 
- `test-stream-writableState-ending.js` walios not run: 
- `test-stream-writableState-uncorked-bufferedRequestCount.js` walios not run: 
- `test-stream-write-drain.js` walios not run: 
- `test-stream-writev.js` walios not run: 
- `test-stream2-base64-single-char-read-end.js` walios not run: 
- `test-stream2-finish-pipe-error.js` walios not run: 
- `test-stream2-push.js` walios not run: 
- `test-stream2-readable-wrap-destroy.js` walios not run: 
- `test-stream2-readable-wrap-empty.js` walios not run: 
- `test-stream2-readable-wrap.js` walios not run: 
- `test-stream3-cork-end.js` walios not run: 
- `test-stream3-cork-uncork.js` walios not run: 
- `test-stream3-pause-then-read.js` walios not run: 
- `test-stringbytes-external.js` walios not run: 
- `test-structuredClone-domexception.js` walios not run: 
- `test-sync-fileread.js` walios not run: 
- `test-timers-clear-object-does-not-throw-error.js` walios not run: 
- `test-timers-destroyed.js` walios not run: 
- `test-timers-enroll-invalid-msecs.js` walios not run: 
- `test-timers-enroll-second-time.js` walios not run: 
- `test-timers-non-integer-delay.js` walios not run: 
- `test-timers-now.js` walios not run: 
- `test-timers-ordering.js` walios not run: 
- `test-timers-promises-scheduler.js` walios not run: 
- `test-timers-reset-process-domain-on-throw.js` walios not run: 
- `test-timers-socket-timeout-removes-other-socket-unref-timer.js` walios not run: 
- `test-timers-uncaught-exception.js` walios not run: 
- `test-timers-unref.js` walios not run: 
- `test-timers-unrefd-interval-still-fires.js` walios not run: 
- `test-timers-zero-timeout.js` walios not run: 
- `test-tls-alert-handling.js` walios not run: 
- `test-tls-buffersize.js` walios not run: 
- `test-tls-ca-concat.js` walios not run: 
- `test-tls-cert-chains-in-ca.js` walios not run: 
- `test-tls-cert-ext-encoding.js` walios not run: 
- `test-tls-client-abort.js` walios not run: 
- `test-tls-client-auth.js` walios not run: 
- `test-tls-client-reject.js` walios not run: 
- `test-tls-client-renegotiation-13.js` walios not run: 
- `test-tls-client-renegotiation-limit.js` walios not run: 
- `test-tls-clientcertengine-unsupported.js` walios not run: 
- `test-tls-close-error.js` walios not run: 
- `test-tls-close-event-after-write.js` walios not run: 
- `test-tls-close-notify.js` walios not run: 
- `test-tls-connect-allow-half-open-option.js` walios not run: 
- `test-tls-connect-given-socket.js` walios not run: 
- `test-tls-connect-hints-option.js` walios not run: 
- `test-tls-connect-hwm-option.js` walios not run: 
- `test-tls-connect-simple.js` walios not run: 
- `test-tls-ecdh.js` walios not run: 
- `test-tls-env-extra-ca-no-crypto.js` walios not run: 
- `test-tls-finished.js` walios not run: 
- `test-tls-friendly-error-message.js` walios not run: 
- `test-tls-generic-stream.js` walios not run: 
- `test-tls-get-ca-certificates-extra-empty.js` walios not run: 
- `test-tls-get-ca-certificates-node-use-system-ca.js` walios not run: 
- `test-tls-get-ca-certificates-system-without-flag.js` walios not run: 
- `test-tls-handshake-nohang.js` walios not run: 
- `test-tls-ip-servername-deprecation.js` walios not run: 
- `test-tls-key-mismatch.js` walios not run: 
- `test-tls-keyengine-unsupported.js` walios not run: 
- `test-tls-keylog-tlsv13.js` walios not run: 
- `test-tls-max-send-fragment.js` walios not run: 
- `test-tls-multi-pfx.js` walios not run: 
- `test-tls-multiple-cas-as-string.js` walios not run: 
- `test-tls-ocsp-callback.js` walios not run: 
- `test-tls-off-thread-cert-loading-disabled.js` walios not run: 
- `test-tls-on-empty-socket.js` walios not run: 
- `test-tls-peer-certificate-multi-keys.js` walios not run: 
- `test-tls-reduced-SECLEVEL-in-cipher.js` walios not run: 
- `test-tls-secure-context-usage-order.js` walios not run: 
- `test-tls-secure-session.js` walios not run: 
- `test-tls-server-capture-rejection.js` walios not run: 
- `test-tls-server-setoptions-clientcertengine.js` walios not run: 
- `test-tls-set-ciphers-error.js` walios not run: 
- `test-tls-set-ciphers.js` walios not run: 
- `test-tls-set-default-ca-certificates-array-buffer.js` walios not run: 
- `test-tls-set-default-ca-certificates-basic.js` walios not run: 
- `test-tls-set-encoding.js` walios not run: 
- `test-tls-set-sigalgs.js` walios not run: 
- `test-tls-sni-server-client.js` walios not run: 
- `test-tls-socket-allow-half-open-option.js` walios not run: 
- `test-tls-socket-constructor-alpn-options-parsing.js` walios not run: 
- `test-tls-socket-default-options.js` walios not run: 
- `test-tls-socket-destroy.js` walios not run: 
- `test-tls-socket-failed-handshake-emits-error.js` walios not run: 
- `test-tls-ticket-invalid-arg.js` walios not run: 
- `test-tls-ticket.js` walios not run: 
- `test-tls-tlswrap-segfault.js` walios not run: 
- `test-tls-translate-peer-certificate.js` walios not run: 
- `test-tls-transport-destroy-after-own-gc.js` walios not run: 
- `test-tls-use-after-free-regression.js` walios not run: 
- `test-tls-wrap-econnreset-localaddress.js` walios not run: 
- `test-tls-wrap-econnreset-socket.js` walios not run: 
- `test-tls-wrap-event-emmiter.js` walios not run: 
- `test-tls-wrap-no-abort.js` walios not run: 
- `test-trace-events-api-worker-disabled.js` walios not run: 
- `test-trace-events-async-hooks-worker.js` walios not run: 
- `test-trace-events-dynamic-enable-workers-disabled.js` walios not run: 
- `test-trace-events-get-category-enabled-buffer.js` walios not run: 
- `test-tty-stdin-end.js` walios not run: 
- `test-tty-stdin-pipe.js` walios not run: 
- `test-url-fileurltopath.js` walios not run: 
- `test-url-format.js` walios not run: 
- `test-url-relative.js` walios not run: 
- `test-url-urltooptions.js` walios not run: 
- `test-util-getcallsite.js` walios not run: 
- `test-util-getcallsites-preparestacktrace.js` walios not run: 
- `test-util-inherits.js` walios not run: 
- `test-util-sleep.js` walios not run: 
- `test-v8-flag-pool-size-0.js` walios not run: 
- `test-v8-stop-coverage.js` walios not run: 
- `test-vm-access-process-env.js` walios not run: 
- `test-vm-create-and-run-in-context.js` walios not run: 
- `test-vm-create-context-arg.js` walios not run: 
- `test-vm-create-context-circular-reference.js` walios not run: 
- `test-vm-cross-context.js` walios not run: 
- `test-vm-global-configurable-properties.js` walios not run: 
- `test-vm-global-non-writable-properties.js` walios not run: 
- `test-vm-is-context.js` walios not run: 
- `test-vm-low-stack-space.js` walios not run: 
- `test-vm-new-script-this-context.js` walios not run: 
- `test-vm-parse-abort-on-uncaught-exception.js` walios not run: 
- `test-vm-syntax-error-message.js` walios not run: 
- `test-vm-util-lazy-properties.js` walios not run: 
- `test-weakref.js` walios fail: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
- `test-webcrypto-constructors.js` walios not run: 
- `test-webcrypto-derivekey-cfrg.js` walios not run: 
- `test-webcrypto-derivekey-ecdh.js` walios not run: 
- `test-webcrypto-derivekey.js` walios not run: 
- `test-webcrypto-encrypt-decrypt-aes.js` walios not run: 
- `test-webcrypto-export-import-ec.js` walios not run: 
- `test-webcrypto-getRandomValues.js` walios not run: 
- `test-webcrypto-sign-verify.js` walios not run: 
- `test-webcrypto-wrap-unwrap.js` walios not run: 
- `test-webstorage.js` walios not run: 
- `test-webstream-encoding-inspect.js` walios not run: 
- `test-webstream-structured-clone-no-leftovers.mjs` walios not run: 
- `test-webstreams-pipeline.js` walios not run: 
- `test-whatwg-encoding-custom-textdecoder-ignorebom.js` walios not run: 
- `test-whatwg-encoding-custom-textdecoder-streaming.js` walios not run: 
- `test-whatwg-events-eventtarget-this-of-listener.js` walios not run: 
- `test-whatwg-readablebytestream.js` walios not run: 
- `test-whatwg-readablebytestreambyob.js` walios not run: 
- `test-whatwg-readablestream.js` walios not run: 
- `test-whatwg-url-canparse.js` walios not run: 
- `test-whatwg-url-custom-href-side-effect.js` walios not run: 
- `test-whatwg-url-custom-properties.js` walios not run: 
- `test-whatwg-url-custom-searchparams-append.js` walios not run: 
- `test-whatwg-url-custom-searchparams-constructor.js` walios not run: 
- `test-whatwg-url-custom-searchparams-getall.js` walios not run: 
- `test-whatwg-url-custom-searchparams-has.js` walios not run: 
- `test-whatwg-url-custom-searchparams-inspect.js` walios not run: 
- `test-whatwg-url-custom-searchparams-keys.js` walios not run: 
- `test-whatwg-url-custom-searchparams-values.js` walios not run: 
- `test-whatwg-url-custom-searchparams.js` walios not run: 
- `test-whatwg-url-custom-setters.js` walios not run: 
- `test-whatwg-url-custom-tostringtag.js` walios not run: 
- `test-whatwg-url-invalidthis.js` walios not run: 
- `test-whatwg-webstreams-adapters-to-readablestream.js` walios not run: 
- `test-whatwg-webstreams-adapters-to-readablewritablepair.js` walios not run: 
- `test-whatwg-webstreams-adapters-to-writablestream.js` walios not run: 
- `test-whatwg-webstreams-compression.js` walios not run: 
- `test-windows-abort-exitcode.js` walios not run: 
- `test-worker-abort-on-uncaught-exception.js` walios not run: 
- `test-worker-cleanexit-with-js.js` walios not run: 
- `test-worker-crypto-sign-transfer-result.js` walios not run: 
- `test-worker-environmentdata.js` walios not run: 
- `test-worker-error-stack-getter-throws.js` walios not run: 
- `test-worker-esm-exit.js` walios not run: 
- `test-worker-esm-missing-main.js` walios not run: 
- `test-worker-esmodule.js` walios not run: 
- `test-worker-exit-from-uncaught-exception.js` walios not run: 
- `test-worker-invalid-workerdata.js` walios not run: 
- `test-worker-message-port-drain.js` walios not run: 
- `test-worker-message-port-multiple-sharedarraybuffers.js` walios not run: 
- `test-worker-messaging-errors-timeout.js` walios not run: 
- `test-worker-name.js` walios not run: 
- `test-worker-no-sab.js` walios not run: 
- `test-worker-onmessage-not-a-function.js` walios not run: 
- `test-worker-ref-onexit.js` walios not run: 
- `test-worker-ref.js` walios not run: 
- `test-worker-relative-path-double-dot.js` walios not run: 
- `test-worker-stdio-flush-inflight.js` walios not run: 
- `test-worker-stdio.js` walios not run: 
- `test-worker-syntax-error-file.js` walios not run: 
- `test-worker-terminate-microtask-loop.js` walios not run: 
- `test-worker-terminate-ref-public-port.js` walios not run: 
- `test-worker-terminate-timers.js` walios not run: 
- `test-worker-terminate-unrefed.js` walios not run: 
- `test-worker-thread-name.js` walios not run: 
- `test-worker-unsupported-eval-on-url.mjs` walios not run: 
- `test-worker-unsupported-path.js` walios not run: 
- `test-worker-vm-context-terminate.js` walios not run: 
- `test-worker.js` walios not run: 
- `test-worker.mjs` walios not run: 
- `test-wrap-js-stream-destroy.js` walios not run: 
- `test-wrap-js-stream-duplex.js` walios not run: 
- `test-wrap-js-stream-read-stop.js` walios not run: 
- `test-zlib-brotli-16GB.js` walios not run: 
- `test-zlib-brotli-flush.js` walios not run: 
- `test-zlib-brotli.js` walios not run: 
- `test-zlib-bytes-read.js` walios not run: 
- `test-zlib-crc32.js` walios not run: 
- `test-zlib-deflate-raw-inherits.js` walios not run: 
- `test-zlib-dictionary-fail.js` walios not run: 
- `test-zlib-dictionary.js` walios not run: 
- `test-zlib-failed-init.js` walios not run: 
- `test-zlib-from-concatenated-gzip.js` walios not run: 
- `test-zlib-from-gzip-with-trailing-garbage.js` walios not run: 
- `test-zlib-from-gzip.js` walios not run: 
- `test-zlib-kmaxlength-rangeerror.js` walios not run: 
- `test-zlib-maxOutputLength.js` walios not run: 
- `test-zlib-no-stream.js` walios not run: 
- `test-zlib-not-string-or-buffer.js` walios not run: 
- `test-zlib-object-write.js` walios not run: 
- `test-zlib-premature-end.js` walios not run: 
- `test-zlib-truncated.js` walios not run: 
- `test-zlib-zero-byte.js` walios not run: 
- `test-zlib-zstd-from-string.js` walios not run: 
- `test-zlib-zstd-kmaxlength-rangeerror.js` walios not run: 
- `test-zlib-zstd-pledged-src-size.js` walios not run: 

