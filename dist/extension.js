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
const fs_1 = require("fs");
const promises_1 = require("fs/promises");
const node_1 = require("vscode-languageclient/node");
const trace_1 = require("./trace");
let client;
let output;
function moduleNames(cfg, key) {
    const names = cfg.get(key);
    if (names == null)
        return null;
    if (!Array.isArray(names) || names.some(name => typeof name !== "string" || !/^[a-z][a-z0-9-]*$/.test(name))) {
        throw new Error(`Invalid sextant.${key}: use lowercase module names, not paths.`);
    }
    return [...new Set(names)];
}
async function serverCommand() {
    const command = vscode.workspace.getConfiguration("sextant").get("serverPath")?.trim();
    if (!command)
        throw new Error("Set sextant.serverPath to the Sextant executable.");
    const candidates = path.isAbsolute(command) ? [command] :
        (process.env.PATH ?? "").split(path.delimiter).filter(dir => path.isAbsolute(dir))
            .map(dir => path.join(dir, command));
    for (const file of candidates) {
        if ((await (0, promises_1.stat)(file).catch(() => undefined))?.isFile() &&
            await (0, promises_1.access)(file, fs_1.constants.X_OK).then(() => true, () => false))
            return file;
    }
    throw new Error(`Cannot run ${command}. Build Sextant, set sextant.serverPath to the absolute executable path in User Settings, then run Sextant: Restart Server.`);
}
async function launchOptions() {
    const cfg = vscode.workspace.getConfiguration("sextant");
    const command = await serverCommand();
    const args = [...(cfg.get("serverArgs") ?? [])];
    const directory = cfg.get("modules.directory") ?? "";
    for (const name of moduleNames(cfg, "modules.enabled") ?? []) {
        if (!path.isAbsolute(directory)) {
            throw new Error("Set sextant.modules.directory to an absolute trusted directory.");
        }
        const file = path.join(directory, name, `sextant-${name}.asd`);
        if (!(await (0, promises_1.stat)(file).catch(() => undefined))?.isFile()) {
            throw new Error(`Cannot load module ${name}: missing ${file}`);
        }
        if (!args.some((arg, i) => arg === "--module" && args[i + 1] === file)) {
            args.push("--module", file);
        }
    }
    const env = { ...process.env };
    const logFile = cfg.get("logFile")?.trim();
    if (logFile)
        env.SEXTANT_LOG = logFile;
    const active = moduleNames(cfg, "modules.active");
    return {
        executable: { command: path.normalize(command), args, options: { env } },
        initialization: active === null ? {} : { sextantExtensions: active },
    };
}
async function moduleStatus(server) {
    if (!server.isRunning())
        throw new Error("Sextant: run Restart Server first.");
    const status = await server.sendRequest("sextant/extensions", {});
    output?.appendLine(`Available modules: ${status.available.join(", ") || "none"}`);
    output?.appendLine(`Active modules: ${status.active.join(", ") || "core only"}`);
    return status;
}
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
    (0, trace_1.registerTrace)(context);
    context.subscriptions.push(vscode.commands.registerCommand("sextant.showOutput", () => {
        output?.show(true);
    }));
    // LanguageClient reads this executable again on restart. Validate the
    // replacement before stopping the old image, which can hold REPL state.
    const serverOptions = { command: "sextant", args: [] };
    let initialization = {};
    context.subscriptions.push(vscode.commands.registerCommand("sextant.debugFile", async () => {
        const doc = vscode.window.activeTextEditor?.document;
        if (doc?.uri.scheme !== "file" || !["lisp", "commonlisp"].includes(doc.languageId) || doc.isDirty) {
            void vscode.window.showWarningMessage("Sextant: open and save a trusted Lisp file before debugging.");
            return false;
        }
        return vscode.debug.startDebugging(vscode.workspace.getWorkspaceFolder(doc.uri), {
            type: "sextant", name: `Sextant: ${path.basename(doc.fileName)}`, request: "launch",
            program: doc.uri.fsPath,
        });
    }), vscode.debug.registerDebugAdapterDescriptorFactory("sextant", {
        async createDebugAdapterDescriptor(session) {
            const config = session.configuration;
            if (config.request === "attach" && !config.socket) {
                throw new Error("Sextant attach requires a runtime socket");
            }
            const args = config.request === "attach" ? ["--connect-runtime", config.socket] : ["--dap"];
            return new vscode.DebugAdapterExecutable(await serverCommand(), args);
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
    const clientOptions = {
        initializationOptions: () => initialization,
        documentSelector: [
            { scheme: "file", language: "lisp" },
            { scheme: "file", language: "commonlisp" },
        ],
        traceOutputChannel: vscode.window.createOutputChannel("Sextant LSP Trace"),
    };
    client = new node_1.LanguageClient("sextant", "Sextant (Common Lisp)", serverOptions, clientOptions);
    const server = client;
    let starting = false;
    async function startServer() {
        if (starting)
            return;
        starting = true;
        try {
            const next = await launchOptions();
            Object.assign(serverOptions, next.executable);
            initialization = next.initialization;
            output?.appendLine(`Sextant: starting ${next.executable.command}`);
            await server.setTrace(toTrace(vscode.workspace.getConfiguration("sextant").get("trace.server")));
            if (server.isRunning())
                await server.restart();
            else
                await server.start();
            const status = await moduleStatus(server);
            const missing = initialization.sextantExtensions?.filter(name => !status.active.includes(name));
            if (missing?.length) {
                void vscode.window.showWarningMessage(`Sextant: inactive modules: ${missing.join(", ")}`);
            }
            vscode.window.setStatusBarMessage(`Sextant: connected (${status.active.length} modules)`, 4000);
            return status;
        }
        catch (err) {
            output?.appendLine(`Sextant: ${String(err)}`);
            void vscode.window.showErrorMessage(`Sextant: ${String(err)}`);
        }
        finally {
            starting = false;
        }
    }
    context.subscriptions.push(vscode.commands.registerCommand("sextant.restartServer", startServer), vscode.commands.registerCommand("sextant.showModules", async () => {
        const status = await moduleStatus(server);
        output?.show(true);
        return status;
    }), vscode.commands.registerCommand("sextant.selectModules", async () => {
        const { available, active } = await moduleStatus(server);
        if (!available.length) {
            return vscode.window.showInformationMessage("Sextant: configure Modules Directory and Enabled in User Settings, then restart the server.");
        }
        const selected = await vscode.window.showQuickPick(available.map(label => ({ label, picked: active.includes(label) })), { canPickMany: true, title: "Sextant: select active providers and restart the language server",
            placeHolder: "No selection means core only. Restart clears the language server's REPL state." });
        if (!selected)
            return;
        const names = available.filter(name => selected.some(item => item.label === name));
        const scope = vscode.workspace.workspaceFolders
            ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
        await vscode.workspace.getConfiguration("sextant").update("modules.active", names.length === available.length ? null : names, scope);
        return startServer();
    }));
    registerSextantCommands(context, server);
    await startServer();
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