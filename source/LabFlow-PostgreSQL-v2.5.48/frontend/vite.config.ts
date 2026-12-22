import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: '../backend/static',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('/recharts/') || id.includes('\\recharts\\') || id.includes('/d3-') || id.includes('\\d3-')) {
            return 'vendor-recharts';
          }
          if (id.includes('/@dnd-kit/') || id.includes('\\@dnd-kit\\')) {
            return 'vendor-dnd';
          }
          if (
            id.includes('/@mui/') || id.includes('\\@mui\\') ||
            id.includes('/@emotion/') || id.includes('\\@emotion\\')
          ) {
            return 'vendor-mui';
          }
          if (
            id.includes('/react/') || id.includes('\\react\\') ||
            id.includes('/react-dom/') || id.includes('\\react-dom\\') ||
            id.includes('/react-router') || id.includes('\\react-router') ||
            id.includes('/scheduler/') || id.includes('\\scheduler\\')
          ) {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
});
