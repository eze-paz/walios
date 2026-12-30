# Contributing to Walios

Thank you for helping. You don't need to know how a kernel works: a clear report of something that broke is a real contribution.

## Report something that broke

[Open an issue](https://github.com/eze-paz/walios/issues/new) with:

- the exact command you ran, or the steps
- what you expected, and what you got (copy the text)
- your browser, its version and your device

One problem per issue. If it also fails on ordinary Linux, it isn't ours.

Found a security problem? Don't post the details in public. Open an issue that only says you found one, and we'll agree on a private way to talk.

## Pick something to work on

- Issues marked [help wanted](https://github.com/eze-paz/walios/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22help%20wanted%22), or the list in [Development](docs/development.md#help-wanted).
- **Small fix?** Just send a pull request.
- **Bigger, or a step of a large issue?** Comment first and say what you plan to do, so two people don't do the same work. For a step of a large issue we'll open a separate issue.
- **Stuck, or stopping?** Say so in the issue. What you found out is useful to the next person, even if it didn't work.

## Set it up

You need git, Python 3 and Node.js 22 or newer.

```
git clone https://github.com/eze-paz/walios
cd walios && python3 demos/coi.py 8765        # open http://127.0.0.1:8765/
```

You don't have to compile anything to work on the kernel: it is JavaScript, and the Linux programs are downloaded. Read [How Walios works](docs/architecture.md) first, then the [repository layout](docs/development.md#repository-layout).

## The rules

1. **Fix Walios, not the program.** If a program works on Linux and fails here, the kernel, the C library or the compiler is wrong. Fix that, and every other program gains too. If only a workaround is possible, put it in [`build/workarounds/`](build/workarounds/README.md) and write why.
2. **Do what Linux does.** Same results, same error codes. When unsure, run it on a real Linux and say what you saw.
3. **No binaries in git.** Send the source and the build script. We build programs on GitHub Actions and publish them.
4. **It has to work in Chrome, Firefox and Safari.** Don't rely on a feature that only one of them has. In particular, **don't use JSPI** (`WebAssembly.promising`, `WebAssembly.Suspending`): support is not mainstream enough yet, and what depends on it breaks Walios for real users ([more](docs/development.md#do-not-use-jspi)).
5. **Prefer the simple fix.** No special cases for one program, and no limits tuned to make one test pass.
6. **Code from other projects** needs a license that allows it. Say where it comes from, and add it to [NOTICE](NOTICE).

A bug in Blink, Wine, Mono or another project we use is best fixed there. Blink changes go to [our fork](https://github.com/eze-paz/blink).

## Test it

Once, for the tests that need a browser:

```
npm i --no-save playwright && npx playwright install chromium
```

| you changed | run |
|---|---|
| anything | `node tests/checks/check-layout.mjs` and `node tests/checks/check-pkg-server.mjs` |
| `kernel/`, `demos/` | `node tests/checks/site-smoke.mjs` (starts the site and runs a command per feature), and the tests in `tests/e2e/` closest to your change |
| `network/` | `node tests/checks/check-wisp-limits.mjs` and `node tests/checks/relay-close.mjs` |
| docs only | the first row |

**A bug fix needs a test** that fails without the fix. Most kernel tests are one file in `tests/e2e/`: copy a short one, such as [`e2e-shared-map.mjs`](tests/e2e/e2e-shared-map.mjs).

**A speed change needs numbers:** before and after, on the same machine, several runs of each, taken in turns.

On a pull request, GitHub runs the repo checks. We run the other browsers and the long tests before merging, so don't worry if you can't.

## Send a pull request

- One change per pull request, against `main`. Small ones get reviewed sooner.
- Say what was wrong, what you changed, and which tests you ran with their result. If you couldn't test something, say that too.
- Title in plain words: what is different now, such as "ls -l shows the right year for old files".
- Match the code around you, and don't reformat lines you didn't change. In comments, write why, not what.
- `main` is the live site: a merge goes out to everyone. That is why we may ask for one more test.
- **Using AI tools is fine.** You answer for the result: understand it, run it, and don't send test results you didn't see yourself.

Your contribution is published under the repository's [MIT license](LICENSE). Changes to a file that has another license keep that one.

## Be kind

Assume good intentions, criticize code and not people, and remember that people here are giving their time. We remove insults and harassment, and people who keep at it.
