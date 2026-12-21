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
exports.traceRows = traceRows;
exports.registerTrace = registerTrace;
const vscode = __importStar(require("vscode"));
const state = vscode.TreeItemCollapsibleState;
class Row extends vscode.TreeItem {
    constructor(label, description = "", site) {
        super(label.replace(/[\r\n]+/g, " "));
        this.children = [];
        this.description = description.replace(/[\r\n]+/g, " ");
        this.tooltip = [label, description].filter(Boolean).join("\n");
        if (site?.path && site.line > 0) {
            const pos = new vscode.Position(site.line - 1, Math.max(0, site.column - 1));
            this.command = { command: "vscode.open", title: "Open source",
                arguments: [vscode.Uri.file(site.path), { selection: new vscode.Range(pos, pos) }] };
            this.tooltip += `\n${site.path}:${site.line}`;
        }
    }
}
function preview(item, annotation = "") {
    return item.value + annotation + (item.matches ?? []).map(m => {
        const evidence = m.evidence === "sameObject" ? "same object" : "possible";
        const target = m.frameId ? `${m.name} in frame ${m.frameId}` : `#${m.callId} ${m.role}[${m.index}]`;
        return `  [${evidence}: ${target}]`;
    }).join("");
}
function variable(item) {
    const row = new Row(item.name, preview(item, item.matchesDatum ? " (matches error datum)" : ""));
    if (item.matchesDatum)
        row.iconPath = new vscode.ThemeIcon("warning", new vscode.ThemeColor("errorForeground"));
    if (item.variablesReference > 0) {
        row.reference = item.variablesReference;
        row.collapsibleState = state.Collapsed;
    }
    return row;
}
function traceRows(trace, frameId) {
    const roots = [];
    if (trace.condition) {
        const condition = variable({ name: trace.condition, value: "", variablesReference: trace.conditionReference });
        condition.iconPath = new vscode.ThemeIcon("error", new vscode.ThemeColor("errorForeground"));
        roots.push(condition);
    }
    for (const frame of trace.frames) {
        const row = new Row(frame.name, frame.source ? `${frame.source.name}:${frame.line}` : "", frame.source && { path: frame.source.path, line: frame.line, column: frame.column });
        row.tooltip = `Frame ${frame.id}: ${row.tooltip}`;
        const matches = frame.bindings.filter(b => b.matchesDatum);
        row.children.push(...matches.map(variable));
        if (frame.expression)
            row.children.push(new Row(frame.expression));
        row.children.push(...frame.bindings.filter(b => !b.matchesDatum).map(variable));
        if (frame.moreBindings)
            row.children.push(new Row("More locals in Variables"));
        if (row.children.length)
            row.collapsibleState =
                frame === trace.frames[0] || frame.id === frameId ? state.Expanded : state.Collapsed;
        roots.push(row);
    }
    if (trace.hiddenFrames)
        roots.push(new Row(`${trace.hiddenFrames} other frames in Call Stack`));
    if (trace.calls?.length) {
        const history = new Row("Recorded calls", trace.requestId ? `Request ${trace.requestId}` : `Thread ${trace.threadId}`);
        history.collapsibleState = state.Expanded;
        roots.push(history);
        // Preorder guarantees a retained parent precedes its children.
        const calls = new Map();
        for (const call of trace.calls) {
            const parent = calls.get(call.parentId ?? -1) ?? history;
            const info = [call.status, `thread ${call.threadId}`];
            if (call.durationUs != null)
                info.push(`${call.durationUs} us`);
            if (call.handoff)
                info.unshift(call.boundary ?? "handoff");
            if (call.handoffDelayUs != null)
                info.push(`delay ${call.handoffDelayUs} us`);
            if (call.entryMissing)
                info.push("entry expired");
            if (call.parentMissing)
                info.push("parent outside view");
            const row = new Row(`#${call.callId} ${call.function}`, info.join(" / "), call.definition);
            row.children.push(new Row("Start", `+${call.startUs} us`));
            for (const [role, items] of [["argument", call.arguments], ["return", call.returns]]) {
                for (const item of items)
                    row.children.push(new Row(`${role}[${item.index}]`, preview(item)));
            }
            row.collapsibleState = state.Collapsed;
            parent.collapsibleState = state.Expanded;
            parent.children.push(row);
            calls.set(call.callId, row);
        }
    }
    if (trace.restarts.length) {
        const row = new Row("Restarts", "Choose Restart... or :restarts");
        row.collapsibleState = state.Collapsed;
        row.children = trace.restarts.map(r => new Row(`[${r.index}] ${r.name}`));
        roots.push(row);
    }
    return roots;
}
async function chooseRestart(stop, stillCurrent) {
    const { session, threadId } = stop;
    const frameId = stop.frameId ?? (await session.customRequest("stackTrace", { threadId, levels: 1 }))
        .stackFrames[0]?.id;
    if (frameId == null || !stillCurrent())
        return;
    const { restarts } = await session.customRequest("sextant/restarts", { threadId, frameId });
    if (!stillCurrent())
        return;
    if (!restarts.length)
        return vscode.window.showInformationMessage("No Lisp restarts at this stop.");
    const choice = await vscode.window.showQuickPick(restarts.map(r => ({
        label: r.name, description: r.description, index: r.index,
    })), { title: `Choose a Lisp restart for thread ${threadId}`, matchOnDescription: true, ignoreFocusOut: true });
    if (!choice || !stillCurrent())
        return;
    const input = await vscode.window.showInputBox({
        title: `${choice.label}: ${choice.description}`,
        ignoreFocusOut: true,
        prompt: "Arguments as a JSON array. Check arity and types before resuming.",
        value: "[]",
        validateInput(value) {
            try {
                if (Array.isArray(JSON.parse(value)))
                    return;
            }
            catch { /* Incomplete input */ }
            return "Enter a JSON array, for example [] or [3].";
        },
    });
    if (!input || !stillCurrent())
        return;
    const accept = await vscode.window.showQuickPick(["Cancel", "Invoke"], {
        title: `Invoke ${choice.label} with ${input}?`,
        ignoreFocusOut: true,
        placeHolder: `This transfers control out of the debugger on thread ${threadId}.`,
    });
    if (accept === "Invoke" && stillCurrent()) {
        await session.customRequest("sextant/invokeRestart", { threadId, frameId, index: choice.index, arguments: JSON.parse(input) });
    }
}
function registerTrace(context) {
    const changed = new vscode.EventEmitter();
    const suspended = new Map();
    let current;
    let owners = new WeakSet();
    const view = vscode.window.createTreeView("sextant.liveTrace", {
        treeDataProvider: {
            onDidChangeTreeData: changed.event,
            getTreeItem: row => row,
            async getChildren(row) {
                const stop = current;
                if (!stop || (row && !owners.has(row)))
                    return [];
                let children;
                try {
                    if (!row) {
                        const body = await stop.session.customRequest("sextant/inspectionTrace", { threadId: stop.threadId, frameId: stop.frameId });
                        if (stop !== current)
                            return [];
                        view.description = `Thread ${body.threadId}` + (body.requestId ? ` / Request ${body.requestId}` : "");
                        children = traceRows(body, stop.frameId);
                    }
                    else if (row.reference) {
                        const body = await stop.session.customRequest("variables", { variablesReference: row.reference, count: 32 });
                        children = body.variables.map(variable);
                    }
                    else
                        children = row.children;
                }
                catch {
                    if (stop !== current)
                        return [];
                    return [new Row("Inspection unavailable. Refresh at a live Sextant stop.")];
                }
                if (stop !== current)
                    return [];
                for (const child of children)
                    owners.add(child);
                return children;
            },
        },
    });
    function select(stop) {
        current = stop;
        owners = new WeakSet();
        view.description = undefined;
        view.message = stop ? undefined : "Pause a Sextant program to inspect live values.";
        changed.fire();
    }
    function followSelection(session) {
        const stops = session && suspended.get(session.id);
        if (!session || !stops?.size)
            return select();
        const item = vscode.debug.activeStackItem;
        if (item?.session.id === session.id && stops.has(item.threadId)) {
            select({ session, threadId: item.threadId, frameId: "frameId" in item ? item.frameId : undefined });
        }
        else {
            select({ session, threadId: [...stops][0] });
        }
    }
    select();
    context.subscriptions.push(view, changed, vscode.commands.registerCommand("sextant.chooseRestart", async () => {
        const stop = current;
        if (!stop)
            return vscode.window.showInformationMessage("Select a stopped Sextant thread first.");
        // The tree can refresh while the picker is open. Pin the request to
        // the original frame ID so even a second stop on this thread is safe.
        return chooseRestart(stop, () => current?.session.id === stop.session.id &&
            current.threadId === stop.threadId && (!stop.frameId || current.frameId === stop.frameId));
    }), vscode.commands.registerCommand("sextant.showTrace", async () => {
        if (current)
            select({ ...current });
        await vscode.commands.executeCommand("sextant.liveTrace.focus");
    }), vscode.debug.registerDebugAdapterTrackerFactory("sextant", {
        createDebugAdapterTracker(session) {
            const stops = new Set();
            suspended.set(session.id, stops);
            return {
                onDidSendMessage(message) {
                    if (message.type !== "event")
                        return;
                    const { event, body } = message;
                    if (event === "stopped" && body?.threadId) {
                        stops.add(body.threadId);
                        if (vscode.debug.activeDebugSession?.id === session.id && !current) {
                            select({ session, threadId: body.threadId });
                        }
                    }
                    else if (event === "continued" || event === "terminated" || event === "exited") {
                        if (event === "continued" && body?.allThreadsContinued === false)
                            stops.delete(body.threadId);
                        else
                            stops.clear();
                        if (current?.session.id === session.id && !stops.has(current.threadId))
                            followSelection(session);
                    }
                },
            };
        },
    }), vscode.debug.onDidTerminateDebugSession(session => {
        suspended.delete(session.id);
        if (current?.session.id === session.id)
            select();
    }), vscode.debug.onDidChangeActiveDebugSession(followSelection));
    if (vscode.debug.onDidChangeActiveStackItem) {
        context.subscriptions.push(vscode.debug.onDidChangeActiveStackItem(item => {
            if (item && suspended.get(item.session.id)?.has(item.threadId))
                followSelection(item.session);
        }));
    }
}
//# sourceMappingURL=trace.js.map