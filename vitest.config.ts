// `defineConfig` comes from the project's Vite rather than `vitest/config`:
// Vitest bundles an older Vite whose plugin types don't accept WXT's.
import { defineConfig } from 'vite';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

// WxtVitest resolves the same "@/..." aliases the extension build uses and
// provides an in-memory `browser` global, so modules can be tested as-is.
export default defineConfig({
  plugins: [WxtVitest()],
});
