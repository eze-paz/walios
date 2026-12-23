// Empty: NetSurf and its JavaScript bridge are gone (sab37). Process workers cached from before (sab33b and older) still import this
// file at start, and without it no program would run in them. Delete it once no such worker is around.
