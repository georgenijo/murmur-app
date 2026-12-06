import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { execFileSync } from "node:child_process";
import { resolve } from "path";

const visualPreview = process.env.MURMUR_VISUAL_PREVIEW === "1";

function uiLatencyBuildId(): string {
  const explicit = process.env.MURMUR_BUILD_ID?.trim();
  if (explicit) return explicit;
  try {
    const revision = execFileSync("git", ["rev-parse", "--short=8", "HEAD"], {
      cwd: __dirname,
      encoding: "utf8",
    }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain"], {
      cwd: __dirname,
      encoding: "utf8",
    }).trim().length > 0;
    return `${revision}${dirty ? "-dirty" : ""}`;
  } catch {
    return "unknown-revision";
  }
}

// https://vitejs.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(__dirname, "./src"),
    },
  },
  define: {
    "import.meta.env.VITE_MURMUR_BUILD_ID": JSON.stringify(uiLatencyBuildId()),
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // 3. tell vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
  // With rollupOptions.input set, Vite's dev dependency scan crawls only those
  // pages, so deps imported only by visual-fixtures.html (@tauri-apps/api/mocks)
  // were discovered on first request. Vite then re-optimized and full-reloaded
  // every open page, wiping state mid-test in a cold CI container (#1224).
  // Scan every HTML entry up front. Dev-server only; builds are unaffected.
  optimizeDeps: {
    entries: ["*.html"],
  },
  // Keep the Playwright fixture bundle separate from the packaged windows.
  build: {
    outDir: visualPreview ? "node_modules/.cache/murmur-visual" : "dist",
    rollupOptions: {
      input: visualPreview ? {
        "visual-fixtures": resolve(__dirname, "visual-fixtures.html"),
      } : {
        main: resolve(__dirname, "index.html"),
        diagnostics: resolve(__dirname, "diagnostics.html"),
        overlay: resolve(__dirname, "overlay.html"),
        "dictation-preview": resolve(__dirname, "dictation-preview.html"),
      },
    },
  },
}));
