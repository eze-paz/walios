import sys, capstone
b = open(sys.argv[1], 'rb').read(); off = int(sys.argv[2], 16); back = int(sys.argv[3]) if len(sys.argv) > 3 else 64
md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_32)
for i in md.disasm(b[off - back: off + 48], off - back):
    print(('=> ' if i.address == off else '   ') + '%x: %s %s' % (i.address, i.mnemonic, i.op_str))
