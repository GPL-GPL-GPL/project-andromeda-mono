import { BrowserWindow, shell } from "electron";
import path from "node:path";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

export class MainWindowFactory {
  public async create(): Promise<BrowserWindow> {
    const mainWindow = new BrowserWindow({
      width: 1280,
      height: 820,
      minWidth: 960,
      minHeight: 640,
      backgroundColor: readDesignTokenValue("appChrome.shellSurface"),
      title: "Project Andromeda",
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        preload: path.join(__dirname, "../preload/index.js")
      }
    });

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      void shell.openExternal(url);
      return { action: "deny" };
    });

    if (process.env["ELECTRON_RENDERER_URL"] !== undefined) {
      await mainWindow.loadURL(process.env["ELECTRON_RENDERER_URL"]);
    } else {
      await mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
    }

    return mainWindow;
  }
}
