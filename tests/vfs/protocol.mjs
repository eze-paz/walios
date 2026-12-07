// walios-vfs protocol — the storage contract every provider must honour.
// Part 1 of WALIOS_GIT_SAFE_STORAGE_PLAN.md (WP1 core): contract + reference
// provider + conformance suite. No existing Walios code is touched.
//
// The contract, in one line: real file semantics — typed entries, binary range
// I/O, atomic exclusive create, atomic replace-by-rename, honest errors — or an
// honest ENOSYS. Never a silent empty file, never a copy/delete pretending to
// be a rename.

// open() flags (bitfield; access mode = flags & ACCESS_MASK)
export const ACCESS_MASK = 3;
export const RDONLY = 1, WRONLY = 2, RDWR = 3;
export const CREAT = 0x04, EXCL = 0x08, TRUNC = 0x10, APPEND = 0x20;

// errnos (values match Linux so guest code can compare directly)
export const E = {
  EPERM: -1, ENOENT: -2, EIO: -5, EBADF: -9, EACCES: -13, EEXIST: -17,
  ENOTDIR: -20, EISDIR: -21, EINVAL: -22, ENOSPC: -28, ENOSYS: -38, ENOTEMPTY: -39,
};

export class VfsError extends Error {
  constructor(errno, msg) { super(msg || 'vfs error ' + errno); this.errno = errno; }
}
export const fail = (errno, msg) => { throw new VfsError(errno, msg); };

// Capabilities a provider must declare honestly. A conformance test for a
// capability a provider does not declare is skipped; a provider that CLAIMS a
// capability and fails its test is broken. Essential set: a provider without
// these cannot back Git.
export const ESSENTIAL = ['rangeIO', 'atomicRename', 'exclusiveCreate', 'locks', 'largeOffsets'];

export function checkCapabilities(caps) {
  const missing = ESSENTIAL.filter((k) => !caps || !caps[k]);
  return { ok: missing.length === 0, missing };
}
