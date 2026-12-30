// The preload side: exposes exactly the named calls to the renderer.
import { contextBridge, ipcRenderer } from "electron";

export function exposeCalls(names: readonly string[]): void {
  const calls = Object.fromEntries(
    [...names, "getState"].map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke(name, ...args)]),
  );
  const onState = (listener: (state: unknown) => void) => {
    ipcRenderer.on("state", (_event, state) => listener(state));
  };
  contextBridge.exposeInMainWorld("tender", { ...calls, onState });
}
