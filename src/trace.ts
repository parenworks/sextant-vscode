import * as vscode from "vscode";

type Site = { path: string; line: number; column: number };
type Match = {
  evidence: string; role: string; name?: string; frameId?: number; callId?: number; index?: number;
};
type Value = { value: string; matches?: Match[] };
type Variable = Value & { name: string; variablesReference: number; matchesDatum?: boolean };
type Snapshot = Value & { index: number };
type Call = {
  callId: number; parentId: number | null; threadId: number; function: string; status: string;
  startUs: number; durationUs?: number; definition?: Site; arguments: Snapshot[]; returns: Snapshot[];
  handoff?: boolean; boundary?: string; handoffDelayUs?: number; entryMissing?: boolean; parentMissing?: boolean;
};
type Frame = {
  id: number; name: string; line: number; column: number; source?: { path: string; name: string };
  expression?: string; bindings: Variable[]; moreBindings?: boolean;
};
type Trace = {
  threadId: number; requestId?: number; condition?: string; conditionReference: number;
  frames: Frame[]; hiddenFrames: number; calls: Call[]; restarts: { index: number; name: string }[];
};
type Selection = { session: vscode.DebugSession; threadId: number; frameId?: number };
type Restart = { index: number; name: string; description: string };

const state = vscode.TreeItemCollapsibleState;

class Row extends vscode.TreeItem {
  children: Row[] = [];
  reference?: number;
  constructor(label: string, description = "", site?: Site) {
    super(label.replace(/[\r\n]+/g, " "));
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

function preview(item: Value, annotation = "") {
  return item.value + annotation + (item.matches ?? []).map(m => {
    const evidence = m.evidence === "sameObject" ? "same object" : "possible";
    const target = m.frameId ? `${m.name} in frame ${m.frameId}` : `#${m.callId} ${m.role}[${m.index}]`;
    return `  [${evidence}: ${target}]`;
  }).join("");
}

function variable(item: Variable) {
  const row = new Row(item.name, preview(item, item.matchesDatum ? " (matches error datum)" : ""));
  if (item.matchesDatum) row.iconPath = new vscode.ThemeIcon("warning", new vscode.ThemeColor("errorForeground"));
  if (item.variablesReference > 0) {
    row.reference = item.variablesReference;
    row.collapsibleState = state.Collapsed;
  }
  return row;
}

export function traceRows(trace: Trace, frameId?: number): Row[] {
  const roots: Row[] = [];
  if (trace.condition) {
    const condition = variable({ name: trace.condition, value: "", variablesReference: trace.conditionReference });
    condition.iconPath = new vscode.ThemeIcon("error", new vscode.ThemeColor("errorForeground"));
    roots.push(condition);
  }
  for (const frame of trace.frames) {
    const row = new Row(frame.name, frame.source ? `${frame.source.name}:${frame.line}` : "",
      frame.source && { path: frame.source.path, line: frame.line, column: frame.column });
    row.tooltip = `Frame ${frame.id}: ${row.tooltip}`;
    const matches = frame.bindings.filter(b => b.matchesDatum);
    row.children.push(...matches.map(variable));
    if (frame.expression) row.children.push(new Row(frame.expression));
    row.children.push(...frame.bindings.filter(b => !b.matchesDatum).map(variable));
    if (frame.moreBindings) row.children.push(new Row("More locals in Variables"));
    if (row.children.length) row.collapsibleState =
      frame === trace.frames[0] || frame.id === frameId ? state.Expanded : state.Collapsed;
    roots.push(row);
  }
  if (trace.hiddenFrames) roots.push(new Row(`${trace.hiddenFrames} other frames in Call Stack`));
  if (trace.calls?.length) {
    const history = new Row("Recorded calls", trace.requestId ? `Request ${trace.requestId}` : `Thread ${trace.threadId}`);
    history.collapsibleState = state.Expanded;
    roots.push(history);
    // Preorder guarantees a retained parent precedes its children.
    const calls = new Map<number, Row>();
    for (const call of trace.calls) {
      const parent = calls.get(call.parentId ?? -1) ?? history;
      const info = [call.status, `thread ${call.threadId}`];
      if (call.durationUs != null) info.push(`${call.durationUs} us`);
      if (call.handoff) info.unshift(call.boundary ?? "handoff");
      if (call.handoffDelayUs != null) info.push(`delay ${call.handoffDelayUs} us`);
      if (call.entryMissing) info.push("entry expired");
      if (call.parentMissing) info.push("parent outside view");
      const row = new Row(`#${call.callId} ${call.function}`, info.join(" / "), call.definition);
      row.children.push(new Row("Start", `+${call.startUs} us`));
      for (const [role, items] of [["argument", call.arguments], ["return", call.returns]] as const) {
        for (const item of items) row.children.push(new Row(`${role}[${item.index}]`, preview(item)));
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

async function chooseRestart(stop: Selection, stillCurrent: () => boolean) {
  const { session, threadId } = stop;
  const frameId = stop.frameId ?? (await session.customRequest("stackTrace", { threadId, levels: 1 }))
    .stackFrames[0]?.id;
  if (frameId == null || !stillCurrent()) return;
  const { restarts }: { restarts: Restart[] } =
    await session.customRequest("sextant/restarts", { threadId, frameId });
  if (!stillCurrent()) return;
  if (!restarts.length) return vscode.window.showInformationMessage("No Lisp restarts at this stop.");
  const choice = await vscode.window.showQuickPick(restarts.map(r => ({
    label: r.name, description: r.description, index: r.index,
  })), { title: `Choose a Lisp restart for thread ${threadId}`, matchOnDescription: true, ignoreFocusOut: true });
  if (!choice || !stillCurrent()) return;
  const input = await vscode.window.showInputBox({
    title: `${choice.label}: ${choice.description}`,
    ignoreFocusOut: true,
    prompt: "Arguments as a JSON array. Check arity and types before resuming.",
    value: "[]",
    validateInput(value) {
      try { if (Array.isArray(JSON.parse(value))) return; } catch { /* Incomplete input */ }
      return "Enter a JSON array, for example [] or [3].";
    },
  });
  if (!input || !stillCurrent()) return;
  const accept = await vscode.window.showQuickPick(["Cancel", "Invoke"], {
    title: `Invoke ${choice.label} with ${input}?`,
    ignoreFocusOut: true,
    placeHolder: `This transfers control out of the debugger on thread ${threadId}.`,
  });
  if (accept === "Invoke" && stillCurrent()) {
    await session.customRequest("sextant/invokeRestart",
      { threadId, frameId, index: choice.index, arguments: JSON.parse(input) });
  }
}

export function registerTrace(context: vscode.ExtensionContext) {
  const changed = new vscode.EventEmitter<void>();
  const suspended = new Map<string, Set<number>>();
  let current: Selection | undefined;
  let owners = new WeakSet<Row>();
  const view = vscode.window.createTreeView<Row>("sextant.liveTrace", {
    treeDataProvider: {
      onDidChangeTreeData: changed.event,
      getTreeItem: row => row,
      async getChildren(row): Promise<Row[]> {
        const stop = current;
        if (!stop || (row && !owners.has(row))) return [];
        let children: Row[];
        try {
          if (!row) {
            const body: Trace = await stop.session.customRequest("sextant/inspectionTrace",
              { threadId: stop.threadId, frameId: stop.frameId });
            if (stop !== current) return [];
            view.description = `Thread ${body.threadId}` + (body.requestId ? ` / Request ${body.requestId}` : "");
            children = traceRows(body, stop.frameId);
          } else if (row.reference) {
            const body: { variables: Variable[] } = await stop.session.customRequest("variables",
              { variablesReference: row.reference, count: 32 });
            children = body.variables.map(variable);
          } else children = row.children;
        } catch {
          if (stop !== current) return [];
          return [new Row("Inspection unavailable. Refresh at a live Sextant stop.")];
        }
        if (stop !== current) return [];
        for (const child of children) owners.add(child);
        return children;
      },
    },
  });

  function select(stop?: Selection) {
    current = stop;
    owners = new WeakSet();
    view.description = undefined;
    view.message = stop ? undefined : "Pause a Sextant program to inspect live values.";
    changed.fire();
  }
  function followSelection(session?: vscode.DebugSession) {
    const stops = session && suspended.get(session.id);
    if (!session || !stops?.size) return select();
    const item = vscode.debug.activeStackItem;
    if (item?.session.id === session.id && stops.has(item.threadId)) {
      select({ session, threadId: item.threadId, frameId: "frameId" in item ? item.frameId : undefined });
    } else {
      select({ session, threadId: [...stops][0] });
    }
  }
  select();
  context.subscriptions.push(view, changed,
    vscode.commands.registerCommand("sextant.chooseRestart", async () => {
      const stop = current;
      if (!stop) return vscode.window.showInformationMessage("Select a stopped Sextant thread first.");
      // The tree can refresh while the picker is open. Pin the request to
      // the original frame ID so even a second stop on this thread is safe.
      return chooseRestart(stop, () => current?.session.id === stop.session.id &&
        current.threadId === stop.threadId && (!stop.frameId || current.frameId === stop.frameId));
    }),
    vscode.commands.registerCommand("sextant.showTrace", async () => {
      if (current) select({ ...current });
      await vscode.commands.executeCommand("sextant.liveTrace.focus");
    }),
    vscode.debug.registerDebugAdapterTrackerFactory("sextant", {
      createDebugAdapterTracker(session) {
        const stops = new Set<number>();
        suspended.set(session.id, stops);
        return {
          onDidSendMessage(message) {
            if (message.type !== "event") return;
            const { event, body } = message;
            if (event === "stopped" && body?.threadId) {
              stops.add(body.threadId);
              if (vscode.debug.activeDebugSession?.id === session.id && !current) {
                select({ session, threadId: body.threadId });
              }
            } else if (event === "continued" || event === "terminated" || event === "exited") {
              if (event === "continued" && body?.allThreadsContinued === false) stops.delete(body.threadId);
              else stops.clear();
              if (current?.session.id === session.id && !stops.has(current.threadId)) followSelection(session);
            }
          },
        };
      },
    }),
    vscode.debug.onDidTerminateDebugSession(session => {
      suspended.delete(session.id);
      if (current?.session.id === session.id) select();
    }),
    vscode.debug.onDidChangeActiveDebugSession(followSelection),
  );
  if (vscode.debug.onDidChangeActiveStackItem) {
    context.subscriptions.push(vscode.debug.onDidChangeActiveStackItem(item => {
      if (item && suspended.get(item.session.id)?.has(item.threadId)) followSelection(item.session);
    }));
  }
}
