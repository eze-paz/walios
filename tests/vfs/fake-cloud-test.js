// Test-only cloud provider for the OPFS bridge (tests/vfs/opfs-conformance.html): every
// download answers 'cloud:<path>'. Loaded by the bridge with importScripts when the page sends
// { t: 'cloud', provider: { workerModule: 'vfs/fake-cloud-test.js' } } (URL relative to the
// bridge worker). Counts downloads in self.__fakeDownloads.
self.__fakeDownloads = 0;
self.SandpieCloud = {
  configure() {},
  connected() { return true; },
  workingRoot() { return ''; },
  async download(path) { self.__fakeDownloads++; return new TextEncoder().encode('cloud:' + path); },
};
