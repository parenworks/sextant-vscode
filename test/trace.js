// Run via --extensionTestsPath in a disposable extension host with SEXTANT_SOURCE set.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const path = require("node:path");
const vscode = require("vscode");

async function wait(check, message) {
  for (let i = 0; i < 160; i++) {
    const result = check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  throw new Error(message);
}

exports.run = async () => {
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder && folder.uri.fsPath === process.env.SEXTANT_TEST_WORKSPACE);
  const extension = vscode.extensions.getExtension("glenn-thompson.sextant-lsp");
  await extension.activate();
  const { traceRows } = require(path.join(extension.extensionPath, "dist/trace"));
  const program = path.join(process.env.SEXTANT_SOURCE, "examples/triage/run.lisp");
  const app = spawn("sbcl", ["--noinform", "--non-interactive", "--load", program,
    "--end-toplevel-options", "--debug", "--async"], { stdio: ["pipe", "pipe", "inherit"] });
  let output = "", session, configured, stopped, trace, resumed;
  app.stdout.on("data", data => { output += data; });
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory("sextant", {
    createDebugAdapterTracker(active) {
      session = active;
      return {
        onDidSendMessage(msg) {
          if (msg.command === "configurationDone") configured = msg.success;
          if (msg.event === "stopped") stopped = msg.body.threadId;
          if (msg.command === "sextant/inspectionTrace" && msg.success) trace = msg.body;
          if (msg.event === "continued") resumed = true;
        },
      };
    },
  });
  try {
    const socket = await wait(() => output.match(/Socket: (\S+)\n/)?.[1], "No fixture socket");
    assert.ok(await vscode.debug.startDebugging(folder,
      { type: "sextant", request: "attach", name: "Triage effect", socket }));
    await wait(() => configured, "No configurationDone");
    await session.customRequest("sextant/setTrace", {
      functions: ["triage::publish-priority", "triage::import-project", "triage::priority-weight"],
    });
    app.stdin.write("\n");
    await wait(() => stopped, "No exception stop");
    await vscode.commands.executeCommand("sextant.showTrace");
    await wait(() => trace, "Live Trace did not request inspection");
    assert.equal(trace.threadId, stopped);
    const rows = traceRows(trace);
    const frame = rows.find(row => row.label.endsWith(" RESCORE"));
    assert.match(frame.command.arguments[0].fsPath, /board\.lisp$/);
    assert.match(frame.children.find(row => row.label === "WEIGHT").description, /possible: #3 return/);
    const board = frame.children.find(row => row.label === "BOARD");
    const fields = await session.customRequest("variables", { variablesReference: board.reference, count: 32 });
    assert.ok(fields.variables.some(v => v.name === "Component ID" && v.value === '"triage"'));
    const history = rows.find(row => row.label === "Recorded calls");
    const writer = history.children[0];
    const importer = writer.children.find(row => row.label.endsWith("IMPORT-PROJECT"));
    assert.match(importer.description, /lattice\.effect.*delay \d+ us/);
    assert.match(writer.command.arguments[0].fsPath, /effects\.lisp$/);
    const restart = trace.restarts.find(r => r.name === "USE-NORMAL-PRIORITY");
    await session.customRequest("sextant/invokeRestart", { frameId: trace.frames[0].id, index: restart.index });
    await wait(() => resumed && app.exitCode === 0, "Did not resume cleanly");
    assert.match(output, /Priority score: 3\n/);
    console.log("PASS Devin Live Trace: attach, Lattice handoff, source, evidence, expansion and recovery");
  } finally {
    tracker.dispose();
    if (app.exitCode === null) app.kill();
    if (session && vscode.debug.activeDebugSession === session) await vscode.debug.stopDebugging(session);
  }
};
