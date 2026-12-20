// Run with --extensionTestsPath in a disposable extension host and workspace.
const assert = require("node:assert/strict");
const vscode = require("vscode");

exports.run = async () => {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  assert.ok(root && root === process.env.SEXTANT_TEST_WORKSPACE, "Use a disposable workspace");
  const names = ["kairos", "fluxion", "spinneret", "parenscript", "asdf", "postgresql", "lattice"];
  const execute = (command) => vscode.commands.executeCommand(`sextant.${command}`);
  const check = async (active) => {
    const status = await execute("showModules");
    assert.deepEqual(status.available, names);
    assert.deepEqual(status.active, active);
    console.log(`PASS Sextant active: ${active.join(", ") || "core only"}`);
  };
  const activate = async (selection) => {
    await vscode.workspace.getConfiguration("sextant").update(
      "modules.active", selection, vscode.ConfigurationTarget.Workspace,
    );
    await execute("restartServer");
  };
  await vscode.extensions.getExtension("glenn-thompson.sextant-lsp").activate();
  await check(names);
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(
    vscode.workspace.workspaceFolders[0].uri, "probe.lisp",
  ));
  await vscode.window.showTextDocument(doc);
  const hasDiagnostic = () => vscode.languages.getDiagnostics(doc.uri)
    .some(d => d.code === "missing-alt" || d.code?.value === "missing-alt");
  for (let i = 0; i < 100 && !hasDiagnostic(); i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(hasDiagnostic(), "Expected Spinneret to diagnose the image without alt text");
  console.log("PASS Spinneret diagnostic");
  await activate(["fluxion", "kairos"]);
  await check(["fluxion", "kairos"]);
  await activate([]);
  await check([]);
  await activate(null);
  await check(names);
};
