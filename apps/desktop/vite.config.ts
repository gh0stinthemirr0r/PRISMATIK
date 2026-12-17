import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import { terminalPlugins } from "./terminal-plugins";

export default defineConfig({
  plugins: [...terminalPlugins(), sveltekit()],
  clearScreen: false,
  preview: { host: '127.0.0.1' },
  server: {
    host: '127.0.0.1',
    port: 1420,
    watch: { ignored: ['**/src-tauri/**', '**/build/**'] },
    strictPort: true
  },
  envPrefix: ['VITE_', 'TAURI_'],
  optimizeDeps: {
    exclude: [
      '@finos/perspective'
    ]
  },
  worker: {
    format: 'es'
  },
  build: {
    // Keep reusable Three.js geometry separate from its WebGL renderer.
    // Both stay behind the market scene's dynamic import.
    rollupOptions: {output: {manualChunks(id) {
      if (id.endsWith("/three/build/three.core.js")) return "three-core";
    }}},
    // Perspective WASM + workers need a modern target; Tauri Windows WebView2 is Chromium-based.
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'esnext',
    minify: process.env.TAURI_ENV_DEBUG ? false : 'esbuild',
    sourcemap: !!process.env.TAURI_ENV_DEBUG
  },
  assetsInclude: ['**/*.wasm']
});
