"""Lightweight ctypes stub for walios (no libffi/_ctypes on wasm).
Satisfies `import ctypes` for libs that reference it but do not make real
FFI calls in the browser (pandas.errors, dateutil.tz Windows path, numpy.ctypeslib
lazy). Any attempt to actually call into native code raises clearly."""
import sys as _sys

__version__ = "1.1.0"

class _StubMeta(type):
    def __getattr__(cls, name): raise AttributeError(name)

class _CData(metaclass=_StubMeta):
    def __init__(self, *a, **k): pass

class Structure(_CData): pass
class Union(_CData): pass
class Array(_CData): pass
class _Pointer(_CData): pass
class _SimpleCData(_CData): pass
class CFuncPtr(_CData):
    # A function-pointer TYPE can be built and an address cast to it (scipy's
    # LowLevelCallable machinery does both at import); calling one needs libffi.
    def __call__(self, *a, **k): _unavail()
_CFuncPtr = CFuncPtr   # the name it has in _ctypes; ctypes re-exports it
class ArgumentError(Exception): pass
class CField: pass

def _c(name):
    return type(name, (_SimpleCData,), {})

# common scalar types referenced in annotations / sizeof
for _n in ("c_bool c_char c_wchar c_byte c_ubyte c_short c_ushort c_int c_uint "
           "c_long c_ulong c_longlong c_ulonglong c_size_t c_ssize_t c_float "
           "c_double c_longdouble c_char_p c_wchar_p c_void_p c_int8 c_int16 "
           "c_int32 c_int64 c_uint8 c_uint16 c_uint32 c_uint64 py_object").split():
    setattr(_sys.modules[__name__], _n, _c(_n))

# Both an OSError and a NotImplementedError. Real ctypes raises OSError when a library cannot
# be loaded, and that is what code that PROBES for one catches: pip's glibc check wraps
# ctypes.CDLL(None) in "except OSError", so a bare NotImplementedError killed
# python3 -m ensurepip (no pip at all). Callers that caught NotImplementedError still do.
class FFIUnavailableError(OSError, NotImplementedError): pass

def _unavail(*a, **k):
    raise FFIUnavailableError("ctypes FFI is unavailable in walios (no libffi)")

CDLL = PyDLL = WinDLL = OleDLL = _unavail
pointer = byref = addressof = sizeof = alignment = resize = _unavail
create_string_buffer = create_unicode_buffer = memmove = memset = string_at = _unavail

# Type construction and address casts carry no FFI: they work (inert objects).
_pointer_types = {}
def POINTER(t):
    p = _pointer_types.get(t)
    if p is None:
        p = _pointer_types[t] = type("LP_" + getattr(t, "__name__", str(t)), (_Pointer,), {"_type_": t})
    return p

def CFUNCTYPE(restype, *argtypes, **kw):
    return type("CFunctionType", (CFuncPtr,), {"_restype_": restype, "_argtypes_": argtypes, "_flags_": 1})
WINFUNCTYPE = PYFUNCTYPE = CFUNCTYPE

def cast(obj, typ):
    o = typ()
    o.value = obj if isinstance(obj, int) else getattr(obj, "value", None)
    return o
def get_errno(): return 0
def set_errno(v): return 0
def WinError(code=None, descr=None): return OSError(descr or "WinError (stub)")
def GetLastError(): return 0
def FormatError(code=0): return "stub"
RTLD_LOCAL = 0; RTLD_GLOBAL = 256; DEFAULT_MODE = 0
SIZEOF_TIME_T = 8
class _NamespaceShim: __getattr__ = staticmethod(lambda n: _unavail)
util = _NamespaceShim()
