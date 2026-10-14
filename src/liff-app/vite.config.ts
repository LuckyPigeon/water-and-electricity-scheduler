import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// https://vite.dev/config/
export default defineConfig({
  plugins: [ react()],
  build: { chunkSizeWarningLimit: 800 }, // LIFF SDK 本身就約 400KB
});
