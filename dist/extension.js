"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
const vscode = __importStar(require("vscode"));
const path = __importStar(require("path"));
const node_1 = require("vscode-languageclient/node");
let client;
let output;
function toTrace(level) {
    switch ((level ?? "off").toLowerCase()) {
        case "verbose":
            return node_1.Trace.Verbose;
        case "messages":
            return node_1.Trace.Messages;
        case "off":
        default:
            return node_1.Trace.Off;
    }
}
async function activate(context) {
    output = vscode.window.createOutputChannel("Sextant");
    output.appendLine("Sextant: activating...");
    context.subscriptions.push(vscode.commands.registerCommand("sextant.showOutput", () => {
        output?.show(true);
    }));
    const cfg = vscode.workspace.getConfiguration("sextant");
    const serverPath = cfg.get("serverPath");
    const serverArgs = cfg.get("serverArgs") ?? [];
    const logFile = (cfg.get("logFile") ?? "").trim();
    if (!serverPath || serverPath.trim().length === 0) {
        output.appendLine("Sextant: sextant.serverPath is not set");
        vscode.window.showErrorMessage("Sextant: sextant.serverPath is not set");
        return;
    }
    const normalizedServerPath = path.normalize(serverPath);
    context.subscriptions.push(vscode.debug.registerDebugAdapterDescriptorFactory("sextant", {
        createDebugAdapterDescriptor(session) {
            const config = session.configuration;
            if (config.request === "attach" && !config.socket) {
                throw new Error("Sextant attach requires a runtime socket");
            }
            const args = config.request === "attach" ? ["--connect-runtime", config.socket] : ["--dap"];
            return new vscode.DebugAdapterExecutable(normalizedServerPath, args);
        },
    }), vscode.languages.registerInlineValuesProvider({ language: "lisp", scheme: "file" }, {
        async provideInlineValues(document, viewport, context, token) {
            const session = vscode.debug.activeDebugSession;
            if (session?.type !== "sextant")
                return [];
            const version = document.version;
            const result = await session.customRequest("sextant/inlineValues", {
                frameId: context.frameId,
                path: document.uri.fsPath,
                text: document.getText(),
                range: { start: viewport.start, end: viewport.end },
            });
            if (token.isCancellationRequested || document.version !== version)
                return [];
            return result.values.map(({ range, text }) => new vscode.InlineValueText(new vscode.Range(range.start.line, range.start.character, range.end.line, range.end.character), text));
        },
    }));
    output.appendLine(`Sextant: serverPath=${normalizedServerPath}`);
    output.appendLine(`Sextant: serverArgs=${JSON.stringify(serverArgs)}`);
    if (logFile.length > 0) {
        output.appendLine(`Sextant: logFile=${logFile}`);
    }
    const env = { ...process.env };
    if (logFile.length > 0) {
        env.SEXTANT_LOG = logFile;
    }
    const serverOptions = {
        command: normalizedServerPath,
        args: serverArgs,
        options: {
            env,
        },
    };
    const clientOptions = {
        documentSelector: [
            { scheme: "file", language: "lisp" },
            { scheme: "file", language: "commonlisp" },
        ],
        traceOutputChannel: vscode.window.createOutputChannel("Sextant LSP Trace"),
    };
    client = new node_1.LanguageClient("sextant", "Sextant (Common Lisp)", serverOptions, clientOptions);
    client.setTrace(toTrace(cfg.get("trace.server")));
    client.onDidChangeState((e) => {
        if (e.newState === 2) {
            output?.appendLine("Sextant: connected");
            vscode.window.setStatusBarMessage("Sextant: connected", 3000);
        }
    });
    try {
        output.appendLine("Sextant: starting language client...");
        client.start();
    }
    catch (err) {
        output.appendLine(`Sextant: failed to start language client: ${String(err)}`);
        output.show(true);
        throw err;
    }
    const restartServer = vscode.commands.registerCommand("sextant.restartServer", async () => {
        if (!client) {
            vscode.window.showErrorMessage("Sextant: client is not active");
            return;
        }
        output?.appendLine("Sextant: restarting language server...");
        try {
            await client.restart();
            vscode.window.setStatusBarMessage("Sextant: language server restarted", 3000);
        }
        catch (err) {
            output?.appendLine(`Sextant: restart failed: ${String(err)}`);
            output?.show(true);
        }
    });
    context.subscriptions.push(restartServer);
    registerSextantCommands(context, client);
    context.subscriptions.push({ dispose: () => client?.stop() });
}
async function deactivate() {
    if (!client)
        return;
    await client.stop();
    client = undefined;
    if (output) {
        output.dispose();
        output = undefined;
    }
}
// Register custom LSP commands for live-image evaluation
function registerSextantCommands(context, client) {
    const evalDefun = vscode.commands.registerTextEditorCommand("sextant.evalDefun", async (editor) => {
        const pos = editor.selection.active;
        const result = await client.sendRequest("sextant/evalDefun", {
            textDocument: { uri: editor.document.uri.toString() },
            position: { line: pos.line, character: pos.character },
        });
        if (result && result.result) {
            vscode.window.showInformationMessage(`Sextant: ${result.result}`);
        }
    });
    const compileFile = vscode.commands.registerTextEditorCommand("sextant.compileAndLoadFile", async (editor) => {
        const result = await client.sendRequest("sextant/compileAndLoadFile", {
            textDocument: { uri: editor.document.uri.toString() },
        });
        if (result && result.result) {
            vscode.window.setStatusBarMessage(`Sextant: ${result.result}`, 3000);
        }
    });
    const loadSystem = vscode.commands.registerCommand("sextant.loadSystem", async () => {
        const name = await vscode.window.showInputBox({
            prompt: "ASDF system name to load",
        });
        if (name) {
            const result = await client.sendRequest("sextant/loadSystem", {
                system: name,
            });
            if (result && result.result) {
                vscode.window.setStatusBarMessage(`Sextant: ${result.result}`, 3000);
            }
        }
    });
    const sysDiag = vscode.commands.registerCommand("sextant.systemDiagnostics", async () => {
        const name = await vscode.window.showInputBox({
            prompt: "ASDF system name",
            placeHolder: "sextant",
        });
        const result = await client.sendRequest("sextant/systemDiagnostics", {
            system: name || "sextant",
        });
        if (result && result.result) {
            output?.appendLine(`System diagnostics: ${result.result}`);
            output?.show(true);
        }
    });
    context.subscriptions.push(evalDefun, compileFile, loadSystem, sysDiag);
}
//# sourceMappingURL=extension.js.map