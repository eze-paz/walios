# Security

## Report a problem

Please don't post the details in public. On the repository's [Security tab](https://github.com/eze-paz/walios/security), choose
**Report a vulnerability**: only the maintainers see it. If that button isn't there, open an issue that says only that you
found a security problem, and we'll agree on a private way to talk.

Say what you did, what happened, and in which browser. A page or a command that shows the problem helps most.

Only the current version (`main`, which is also the live site) gets fixes.

## What is not a security problem here

- Inside Walios you are root, and programs are not protected from each other, so one program reading another's files is expected.
- A bug in a packaged program, such as OpenSSL or git, belongs to that project. If Walios ships an old version with a known
  hole, tell us in a normal issue.

Not sure? Report it privately.
