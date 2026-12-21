# Sextant for Common Lisp 0.1.0

Use with Sextant 0.5.0 and VS Code 1.90+ or a compatible editor such
as Devin Desktop. The VSIX does not include the SBCL executable.

## Changes since 0.0.8

- Run **Sextant: Debug Current File** on a saved Lisp file, or attach to
  an application's private runtime socket.
- Open **Sextant: Show Live Trace** to inspect live objects, source
  expressions, matching error values, call history and callback handoffs.
- Use **Sextant: Choose Restart...** to review a restart's description,
  enter a JSON argument array and confirm the transfer of control.
- Configure trusted language providers in User Settings and select the
  active subset per workspace. The default is core only.

## First session

Install `sextant-lsp-0.1.0.vsix` using **Extensions: Install from VSIX**.
Set `sextant.serverPath` to the absolute path of the 0.5.0 executable.
Open the server's `tests/debug-fixture.lisp` in a trusted workspace and
launch it. Select `FIXTURE-FAILURE`, inspect `WEIGHT` and invoke `USE-WEIGHT`
with `[3]`. Expect `Recovered: 36`.

Check restart argument types and arity yourself. Continue is not a repair.
Live references expire when execution resumes. Restarting the language
server discards its REPL state, not a separately attached application.
