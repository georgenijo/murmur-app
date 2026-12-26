import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { flog } from "./lib/log";
import { startMainPage } from "./lib/dictationOwner";
import { NativeWindowLifecycle } from "./lib/windowLifecycle";
import { AppearanceProvider } from "./lib/hooks/useAppearance";
import { hydrateSettingsFromDisk, ownSettingsMigrations } from "./lib/settings";
import {
  hydrateThemeLibraryFromDisk,
  hydrateUserDataFromDisk,
} from "./lib/durableUserData";
import "./styles.css";

// Only the main entry owns the document viewport; companion windows share CSS.
document.documentElement.classList.add("murmur-main-window");
ownSettingsMigrations();

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);

// Seed synchronous localStorage caches from their Rust-owned durable copies
// before the first render. History and stats are main-window data; settings is
// hydrated by every window entry because overlay rendering also consumes it.
// A page replacing a released one waits for the overlay page's last writes.
startMainPage().then(() => Promise.all([
  hydrateSettingsFromDisk(),
  hydrateUserDataFromDisk(),
  hydrateThemeLibraryFromDisk(),
])).finally(() => {
  flog.info('system.launch_frontend_hydrated');
  root.render(
    <React.StrictMode>
      <AppearanceProvider>
        <NativeWindowLifecycle>
          <App />
        </NativeWindowLifecycle>
      </AppearanceProvider>
    </React.StrictMode>,
  );
});
