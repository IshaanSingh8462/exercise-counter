import { defineConfig } from 'vite';
import { fileURLToPath } from 'url';

// Makes http://localhost:5173/ open the tabbed page (Pushups tab) instead of index.html.
function openWorkoutsAtRoot() {
  const rewrite = (req, _res, next) => {
    const path = (req.url || '').split('?')[0];
    if (path === '/' || path === '/index.html') req.url = '/workouts.html';
    next();
  };
  return {
    name: 'open-workouts-at-root',
    configureServer(server) {
      server.middlewares.use(rewrite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite);
    },
  };
}

export default defineConfig({
  plugins: [openWorkoutsAtRoot()],
  build: {
    rollupOptions: {
      input: {
        workouts: fileURLToPath(new URL('./workouts.html', import.meta.url)),
      },
    },
  },
});
