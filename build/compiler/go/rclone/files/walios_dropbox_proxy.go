package dropbox

import "os"

// walios: WALIOS_DROPBOX_PROXY (e.g. http://dropbox.<a name the host serves>) sends every Dropbox API call
// there as plain HTTP, as <proxy>/<api|content|notify>/2/<namespace>/<route>. The host
// answers it: it adds the real token and the namespace header, so no Dropbox
// credential ever enters the guest (rclone holds a placeholder token).
var waliosProxy = os.Getenv("WALIOS_DROPBOX_PROXY")
