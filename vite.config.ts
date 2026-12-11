import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/** The HEIC decoder is 3 MB and rarely needed, so it stays a file of its own. */
function heicDecoder(): Plugin {
  const source = () => readFileSync('node_modules/heic-to/dist/iife/heic-to.js');
  return {
    name: 'heic-decoder',
    configureServer(server) {
      server.middlewares.use('/heic-to.js', (_, res) => {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(source());
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'heic-to.js', source: source() });
      const notice = ['jszip/LICENSE.markdown', 'mp4-muxer/LICENSE', 'heic-to/LICENSE']
        .map((file) => `${file.split('/')[0]}\n\n${readFileSync(`node_modules/${file}`, 'utf8')}`);
      this.emitFile({ type: 'asset', fileName: 'licenses.txt', source: notice.join('\n\n----\n\n') });
    },
  };
}

/** Browsers refuse modules from file://, so the built page uses a plain script. */
function plainScript(): Plugin {
  return {
    name: 'plain-script',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (html) => html
        .replace(/ *<script>if \(location\.protocol.*<\/script>\n/, '') // sends a double click on the source page here
        .replace('<script type="module" crossorigin', '<script defer')
        .replace('<link rel="stylesheet" crossorigin', '<link rel="stylesheet"'),
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [heicDecoder(), plainScript()],
  build: {
    target: 'es2022',
    modulePreload: false,
    cssCodeSplit: false, // a file of its own; the default puts it into the script, which loads later
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      // Names without hashes: dist/ is committed, so every build should change little.
      output: { format: 'iife', entryFileNames: 'app.js', assetFileNames: 'app[extname]' },
    },
  },
  server: {
    // `npm run dev` next to a running server.py, which accepts only its own pages.
    proxy: {
      '/api': {
        target: process.env.STUDIO ?? 'http://127.0.0.1:8123',
        changeOrigin: true,
        configure: (proxy) => proxy.on('proxyReq', (req) => req.removeHeader('origin')),
      },
    },
  },
});
