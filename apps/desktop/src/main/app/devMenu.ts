import { app, BrowserWindow, dialog, Menu, shell, type MenuItemConstructorOptions } from "electron";

import type { CatalogRepository } from "@andromeda/shared/db";

import type { LocalAppDataPathResolver } from "../platform/localAppDataPathResolver";

export interface DevMenuDependencies {
  readonly catalogRepository: CatalogRepository;
  readonly appDataPathResolver: LocalAppDataPathResolver;
  readonly persistDatabase: () => Promise<void>;
  readonly getMainWindow: () => BrowserWindow | null;
  readonly isDevelopment: boolean;
}

/**
 * Builds and installs an Electron Application Menu tuned for the local
 * power user. In development mode the menu also exposes "reset onboarding"
 * and "open appdata folder" affordances so the user can iterate on first-run
 * flow + cross-app state without manual filesystem fiddling.
 *
 * Cross-platform: on macOS the menu shows under the app menu bar; on Windows
 * it shows as the window menu under File / Edit / View / Window / Help.
 */
export function installApplicationMenu(deps: DevMenuDependencies): void {
  const isDev = deps.isDevelopment;

  const fileSubmenu: MenuItemConstructorOptions[] = [];

  if (isDev) {
    fileSubmenu.push(
      {
        label: "Reset Onboarding (demote all to dormant)",
        click: () => {
          void resetOnboarding(deps);
        }
      },
      {
        label: "Open AppData Folder",
        accelerator: "CmdOrCtrl+Alt+A",
        click: () => {
          void shell.openPath(deps.appDataPathResolver.rootPath);
        }
      },
      { type: "separator" }
    );
  }

  fileSubmenu.push({ role: "quit" });

  const viewSubmenu: MenuItemConstructorOptions[] = [
    { role: "reload", accelerator: "CmdOrCtrl+R" },
    { role: "forceReload", accelerator: "CmdOrCtrl+Shift+R" },
    { role: "toggleDevTools", accelerator: "F12" },
    { type: "separator" },
    { role: "resetZoom" },
    { role: "zoomIn" },
    { role: "zoomOut" },
    { type: "separator" },
    { role: "togglefullscreen" }
  ];

  const windowSubmenu: MenuItemConstructorOptions[] = [
    { role: "minimize" },
    { role: "close" }
  ];

  const helpSubmenu: MenuItemConstructorOptions[] = [
    {
      label: "About Andromeda Mono",
      click: () => {
        const win = deps.getMainWindow();
        const message = [
          "Andromeda Mono",
          `Version: ${app.getVersion()}`,
          `App data: ${deps.appDataPathResolver.rootPath}`,
          `Mode: ${isDev ? "development" : "production"}`,
          `Electron: ${process.versions.electron ?? "unknown"}`,
          `Chromium: ${process.versions.chrome ?? "unknown"}`,
          `Node: ${process.versions.node ?? "unknown"}`
        ].join("\n");
        void dialog.showMessageBox(win ?? undefined as unknown as BrowserWindow, {
          type: "info",
          title: "Andromeda Mono",
          message: "Andromeda Mono",
          detail: message,
          buttons: ["OK"]
        });
      }
    }
  ];

  const template: MenuItemConstructorOptions[] = [
    { label: "File", submenu: fileSubmenu },
    { role: "editMenu" },
    { label: "View", submenu: viewSubmenu },
    { label: "Window", submenu: windowSubmenu },
    { label: "Help", submenu: helpSubmenu }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

async function resetOnboarding(deps: DevMenuDependencies): Promise<void> {
  try {
    const entries = await deps.catalogRepository.list();
    let demoted = 0;
    for (const entry of entries) {
      if (entry.lifecycle === "selected" || entry.lifecycle === "pinned") {
        await deps.catalogRepository.setLifecycle(entry.id, "dormant");
        demoted += 1;
      }
    }
    await deps.persistDatabase();
    const win = deps.getMainWindow();
    void dialog.showMessageBox(win ?? undefined as unknown as BrowserWindow, {
      type: "info",
      title: "Reset onboarding",
      message: `Demoted ${demoted} project(s) to dormant.`,
      detail:
        "The next reload will route the renderer through the onboarding wizard. " +
        "Use View > Reload to trigger it now.",
      buttons: ["OK"]
    });
  } catch (error) {
    const win = deps.getMainWindow();
    const message = error instanceof Error ? error.message : String(error);
    void dialog.showMessageBox(win ?? undefined as unknown as BrowserWindow, {
      type: "error",
      title: "Reset onboarding failed",
      message: "Reset onboarding failed",
      detail: message,
      buttons: ["OK"]
    });
  }
}
