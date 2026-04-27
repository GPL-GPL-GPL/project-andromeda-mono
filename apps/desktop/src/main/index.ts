import path from "node:path";

import { app, BrowserWindow } from "electron";

import { LocalAppDataPathResolver } from "./platform/localAppDataPathResolver";
import { andromedaAppDataPolicy } from "@andromeda/shared/platform/appDataPolicy";
import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

class AndromedaDesktopApplication {
  private mainWindow: BrowserWindow | null = null;

  public async start(): Promise<void> {
    app.setName(andromedaAppDataPolicy.rootDirectoryName);
    await app.whenReady();

    const appDataPathResolver = LocalAppDataPathResolver.fromElectronApp(app);
    await appDataPathResolver.ensureRealms();

    await this.createMainWindow();

    app.on("activate", async () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        await this.createMainWindow();
      }
    });
  }

  private async createMainWindow(): Promise<void> {
    const preloadPath = path.join(__dirname, "../preload/index.js");
    const window = new BrowserWindow({
      width: 1440,
      height: 900,
      title: "Andromeda",
      backgroundColor: readDesignTokenValue("appChrome.shellSurface"),
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });

    if (process.env["ELECTRON_RENDERER_URL"] !== undefined) {
      await window.loadURL(process.env["ELECTRON_RENDERER_URL"]);
    } else {
      const indexPath = path.join(__dirname, "../renderer/index.html");
      await window.loadFile(indexPath);
    }

    this.mainWindow = window;
    window.on("closed", () => {
      if (this.mainWindow === window) {
        this.mainWindow = null;
      }
    });
  }
}

void new AndromedaDesktopApplication().start();

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
