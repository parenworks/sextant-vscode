// Run with --extensionTestsPath in a disposable workspace containing the server's debug fixture.
const assert = require("node:assert/strict");
const path = require("node:path");
const vscode = require("vscode");

async function until(probe, message) {
  for (let i = 0; i < 160; i++) {
    const result = probe();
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
  const uri = vscode.Uri.joinPath(folder.uri, "debug-fixture.lisp");
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
  let session, stopped, trace, output = "", resumed;
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory("sextant", {
    createDebugAdapterTracker(active) {
      session = active;
      return {
        onDidSendMessage(msg) {
          if (msg.event === "stopped") stopped = msg.body.threadId;
          if (msg.command === "sextant/inspectionTrace" && msg.success) trace = msg.body;
          if (msg.event === "output") output += msg.body.output;
          if (msg.event === "continued") resumed = true;
        },
      };
    },
  });
  try {
    assert.ok(await vscode.commands.executeCommand("sextant.debugFile"));
    await until(() => stopped, "No exception stop");
    await vscode.commands.executeCommand("sextant.showTrace");
    await until(() => trace, "No Live Trace response");
    const frame = trace.frames[0];
    assert.equal(frame.name, "FIXTURE-FAILURE");
    const rows = traceRows(trace);
    const top = rows.find(row => row.label.includes("FIXTURE-FAILURE"));
    assert.equal(top.children[0].label, "WEIGHT");
    assert.equal(top.command.arguments[0].fsPath, uri.fsPath);
    assert.match(top.children.find(r => r.label === "WEIGHT").description, /NIL.*matches error datum/);
    const project = top.children.find(r => r.label === "PROJECT");
    const fields = await session.customRequest("variables", { variablesReference: project.reference });
    assert.ok(fields.variables.some(v => v.name === "NAME" && v.value === '"Project"'));
    const evaluate = async expression => (await session.customRequest("evaluate",
      { context: "repl", frameId: frame.id, expression })).result;
    assert.equal(await evaluate("(+ issues 1)"), "13");
    const index = (await evaluate(":restarts")).match(/^(\d+): USE-WEIGHT /m)?.[1];
    assert.ok(index);
    console.log("Ready for Live Trace review");
    if (process.env.SEXTANT_TEST_PAUSE_MS) {
      await new Promise(resolve => setTimeout(resolve, Number(process.env.SEXTANT_TEST_PAUSE_MS)));
    }
    if (process.env.SEXTANT_TEST_PICKER) {
      await vscode.commands.executeCommand("sextant.chooseRestart");
    } else {
      await evaluate(`:restart ${index} [3]`);
    }
    await until(() => resumed, "Restart did not resume the worker");
    await until(() => output.includes("Recovered: 36"), `Missing recovery output: ${output}`);
    console.log("PASS first session: launch, trace, live values, evaluation, USE-WEIGHT [3] and recovery");
  } finally {
    tracker.dispose();
    if (session && vscode.debug.activeDebugSession === session) await vscode.debug.stopDebugging(session);
  }
};
