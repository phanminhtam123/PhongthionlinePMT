import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'scanner/manifest.webmanifest',
          'scanner/icon.svg',
          'scanner/icon-maskable.svg',
          'scanner/apple-touch-icon.png',
          'scanner/pwa-192x192.png',
          'scanner/pwa-512x512.png',
          'scanner/pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/',
          name: 'Phòng thi Toán online',
          short_name: 'Thi Toán',
          description:
            'Ứng dụng tạo đề thi trắc nghiệm Toán trực tuyến từ LaTeX, Word, PDF với MathJax, bảng biến thiên, đồ thị, xuất link dạng web và thống kê điểm.',
          lang: 'vi',
          theme_color: '#14503c',
          background_color: '#f3f6f4',
          display: 'standalone',
          orientation: 'any',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          globIgnores: ['**/assets/aistudio/**'],
          maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          navigateFallbackDenylist: [/^\/api\//, /^\/__\//, /^\/scanner(\/|$)/],
          runtimeCaching: [
            {
              urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/(firestore|firebase|firebaseinstallations|identitytoolkit|securetoken)\.googleapis\.com\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: ({ url }) => /^\/scanner(\/|$)/.test(url.pathname),
              handler: 'NetworkFirst',
              options: {
                cacheName: 'scanner-app-cache',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/(mathjax|pdf\.js)\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'math-cdn-cache',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 90,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
          // Ensure /scanner/index.html only references its own manifest, not the main app manifest injected by vite-plugin-pwa.
          const scannerDistHtml = path.join(distDir, 'scanner/index.html');
          if (fs.existsSync(scannerDistHtml)) {
            const html = fs.readFileSync(scannerDistHtml, 'utf-8');
            const cleaned = html.replace(/\s*<link\s+rel=["']manifest["']\s+href=["']\/manifest\.webmanifest["']\s*\/?>/gi, '');
            if (cleaned !== html) {
              fs.writeFileSync(scannerDistHtml, cleaned, 'utf-8');
            }
          }
        },
      },
      {
        name: 'scanner-keep-own-manifest',
        enforce: 'post',
        transformIndexHtml(html, ctx) {
          if (
            html.includes('/scanner/manifest.webmanifest') ||
            ctx.filename.replace(/\\/g, '/').endsWith('/scanner/index.html')
          ) {
            return html.replace(
              /\s*<link\s+rel=["']manifest["']\s+href=["']\/manifest\.webmanifest["']\s*\/?>/gi,
              '',
            );
          }
          return html;
        },
      },
    ],
    build: {
      rolldownOptions: {
        input: {
          main: path.resolve(import.meta.dirname, 'index.html'),
          scanner: path.resolve(import.meta.dirname, 'scanner/index.html'),
        },
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'react-vendor',
                test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 30,
              },
              {
                name: 'icons-vendor',
                test: /node_modules[\\/]lucide-react[\\/]/,
                priority: 25,
              },
              {
                name: 'firebase-vendor',
                test: /node_modules[\\/](firebase|@firebase)[\\/]/,
                priority: 25,
              },
              {
                name: 'office-vendor',
                test: /node_modules[\\/](xlsx|mammoth|jszip)[\\/]/,
                priority: 20,
              },
              {
                name: 'pdf-vendor',
                test: /node_modules[\\/]pdfjs-dist[\\/]/,
                priority: 20,
              },
              {
                name: 'scanner-shared',
                test: /src[\\/](lib[\\/]documentScanner|hooks[\\/]usePWAInstall|components[\\/]ErrorBoundary)/,
                priority: 15,
              },
            ],
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
