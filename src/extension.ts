import * as vscode from "vscode";
import * as path from "path";
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  Trace,
} from "vscode-languageclient/node";

let client: LanguageClient | undefined;
let output: vscode.OutputChannel | undefined;

function toTrace(level: string | undefined): Trace {
  switch ((level ?? "off").toLowerCase()) {
    case "verbose":
      return Trace.Verbose;
    case "messages":
      return Trace.Messages;
    case "off":
    default:
      return Trace.Off;
  }
}

export async function activate(context: vscode.ExtensionContext) {
  output = vscode.window.createOutputChannel("Sextant");
  output.appendLine("Sextant: activating...");

  context.subscriptions.push(
    vscode.commands.registerCommand("sextant.showOutput", () => {
      output?.show(true);
    }),
  );

  const cfg = vscode.workspace.getConfiguration("sextant");
  const serverPath = cfg.get<string>("serverPath");
  const serverArgs = cfg.get<string[]>("serverArgs") ?? [];
  const logFile = (cfg.get<string>("logFile") ?? "").trim();

  if (!serverPath || serverPath.trim().length === 0) {
    output.appendLine("Sextant: sextant.serverPath is not set");
    vscode.window.showErrorMessage("Sextant: sextant.serverPath is not set");
    return;
  }

  const normalizedServerPath = path.normalize(serverPath);
  context.subscriptions.push(
    vscode.debug.registerDebugAdapterDescriptorFactory("sextant", {
      createDebugAdapterDescriptor(session) {
        const config = session.configuration;
        if (config.request === "attach" && !config.socket) {
          throw new Error("Sextant attach requires a runtime socket");
        }
        const args = config.request === "attach" ? ["--connect-runtime", config.socket] : ["--dap"];
        return new vscode.DebugAdapterExecutable(normalizedServerPath, args);
      },
    }),
    vscode.languages.registerInlineValuesProvider({ language: "lisp", scheme: "file" }, {
      async provideInlineValues(document, viewport, context, token) {
        const session = vscode.debug.activeDebugSession;
        if (session?.type !== "sextant") return [];
        const version = document.version;
        const result = await session.customRequest("sextant/inlineValues", {
          frameId: context.frameId,
          path: document.uri.fsPath,
          text: document.getText(),
          range: { start: viewport.start, end: viewport.end },
        });
        if (token.isCancellationRequested || document.version !== version) return [];
        return result.values.map(({ range, text }: { range: vscode.Range; text: string }) =>
          new vscode.InlineValueText(new vscode.Range(
            range.start.line, range.start.character, range.end.line, range.end.character,
          ), text));
      },
    }),
  );
  output.appendLine(`Sextant: serverPath=${normalizedServerPath}`);
  output.appendLine(`Sextant: serverArgs=${JSON.stringify(serverArgs)}`);
  if (logFile.length > 0) {
    output.appendLine(`Sextant: logFile=${logFile}`);
  }

  const env = { ...process.env };
  if (logFile.length > 0) {
    env.SEXTANT_LOG = logFile;
  }

  const serverOptions: ServerOptions = {
    command: normalizedServerPath,
    args: serverArgs,
    options: {
      env,
    },
  };

  const clientOptions: LanguageClientOptions = {
    documentSelector: [
      { scheme: "file", language: "lisp" },
      { scheme: "file", language: "commonlisp" },
    ],
    traceOutputChannel: vscode.window.createOutputChannel("Sextant LSP Trace"),
  };

  client = new LanguageClient(
    "sextant",
    "Sextant (Common Lisp)",
    serverOptions,
    clientOptions,
  );

  client.setTrace(toTrace(cfg.get<string>("trace.server")));

  client.onDidChangeState((e: { newState: number }) => {
    if (e.newState === 2) {
      output?.appendLine("Sextant: connected");
      vscode.window.setStatusBarMessage("Sextant: connected", 3000);
    }
  });

  try {
    output.appendLine("Sextant: starting language client...");
    client.start();
  } catch (err) {
    output.appendLine(`Sextant: failed to start language client: ${String(err)}`);
    output.show(true);
    throw err;
  }

  const restartServer = vscode.commands.registerCommand(
    "sextant.restartServer",
    async () => {
      if (!client) {
        vscode.window.showErrorMessage("Sextant: client is not active");
        return;
      }
      output?.appendLine("Sextant: restarting language server...");
      try {
        await client.restart();
        vscode.window.setStatusBarMessage(
          "Sextant: language server restarted",
          3000,
        );
      } catch (err) {
        output?.appendLine(`Sextant: restart failed: ${String(err)}`);
        output?.show(true);
      }
    },
  );
  context.subscriptions.push(restartServer);

  registerSextantCommands(context, client);
  context.subscriptions.push({ dispose: () => client?.stop() });
}

export async function deactivate(): Promise<void> {
  if (!client) return;
  await client.stop();
  client = undefined;
  if (output) {
    output.dispose();
    output = undefined;
  }
}

// Register custom LSP commands for live-image evaluation
function registerSextantCommands(
  context: vscode.ExtensionContext,
  client: LanguageClient,
) {
  const evalDefun = vscode.commands.registerTextEditorCommand(
    "sextant.evalDefun",
    async (editor) => {
      const pos = editor.selection.active;
      const result = await client.sendRequest("sextant/evalDefun", {
        textDocument: { uri: editor.document.uri.toString() },
        position: { line: pos.line, character: pos.character },
      });
      if (result && (result as any).result) {
        vscode.window.showInformationMessage(
          `Sextant: ${(result as any).result}`,
        );
      }
    },
  );

  const compileFile = vscode.commands.registerTextEditorCommand(
    "sextant.compileAndLoadFile",
    async (editor) => {
      const result = await client.sendRequest("sextant/compileAndLoadFile", {
        textDocument: { uri: editor.document.uri.toString() },
      });
      if (result && (result as any).result) {
        vscode.window.setStatusBarMessage(
          `Sextant: ${(result as any).result}`,
          3000,
        );
      }
    },
  );

  const loadSystem = vscode.commands.registerCommand(
    "sextant.loadSystem",
    async () => {
      const name = await vscode.window.showInputBox({
        prompt: "ASDF system name to load",
      });
      if (name) {
        const result = await client.sendRequest("sextant/loadSystem", {
          system: name,
        });
        if (result && (result as any).result) {
          vscode.window.setStatusBarMessage(
            `Sextant: ${(result as any).result}`,
            3000,
          );
        }
      }
    },
  );

  const sysDiag = vscode.commands.registerCommand(
    "sextant.systemDiagnostics",
    async () => {
      const name = await vscode.window.showInputBox({
        prompt: "ASDF system name",
        placeHolder: "sextant",
      });
      const result = await client.sendRequest("sextant/systemDiagnostics", {
        system: name || "sextant",
      });
      if (result && (result as any).result) {
        output?.appendLine(`System diagnostics: ${(result as any).result}`);
        output?.show(true);
      }
    },
  );

  context.subscriptions.push(evalDefun, compileFile, loadSystem, sysDiag);
}
