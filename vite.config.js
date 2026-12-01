import { defineConfig } from 'vite';
// Relative base so the build runs from any path (itch.io serves games from a subfolder).
export default defineConfig({ base: './', build: { target: 'es2020' } });
