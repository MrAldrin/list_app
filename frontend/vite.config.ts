import { fileURLToPath } from 'node:url';
import adapterBun from '@sveltejs/adapter-bun';
import adapterStatic from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => ({
	plugins: [
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},

			// Keep a static build for local previews. Production uses the Bun adapter.
			adapter:
				mode === 'typescript-server'
					? adapterBun({
							out: 'build-ts',
							envPrefix: 'LISTR_TS_',
							serverOptions: { hostname: '127.0.0.1' }
						})
					: adapterStatic({ fallback: 'index.html' }),
			// The TypeScript hook enforces the exact origin for writes.
			// Run them before rejecting form bodies so the API can return its JSON error.
			csrf: { trustedOrigins: mode === 'typescript-server' ? ['*'] : [] },
			// The layout registers the worker after the legacy /sw.js cleanup gate.
			serviceWorker: { register: false },
			// The worker serves the root shell at deep links too. Its assets must
			// resolve from the origin, not the location of the current page.
			paths: { relative: mode !== 'typescript-server' },
			// Put a page's styles inside its HTML. One phone opened an invitation
			// link without loading the linked style files, so the page was unstyled.
			inlineStyleThreshold: Infinity
		})
	],
	server: {
		proxy:
			mode === 'typescript-server'
				? undefined
				: {
						// The dev server forwards API calls to the local Bun server, so the browser
						// sees one origin and cookies work. The Host header is kept
						// (no changeOrigin), so the server's same-origin check still passes.
						// Responses are streamed as they arrive, so Server-Sent Events work too.
						'/api': { target: 'http://localhost:8080' },
						// Home-screen install: Bun makes the manifests and serves the icons.
						'^/(manifest\\.webmanifest|room-manifest/)': { target: 'http://localhost:8080' },
						'/static/icons/': { target: 'http://localhost:8080' }
					}
	},
	// Components render only in the browser, including in tests.
	resolve: process.env.VITEST ? { conditions: ['browser'] } : undefined,
	test: {
		// Inline the real Effect driver; only its Bun native binding changes under Node.
		server: { deps: { inline: ['@effect/sql-sqlite-bun'] } },
		alias: {
			'bun:sqlite': fileURLToPath(new URL('./src/lib/test-support/node-sqlite.ts', import.meta.url))
		},
		// Reuse transforms between test runs; a clean install clears this ignored cache.
		fsModuleCache: true,
		allowOnly: false,
		include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
		coverage: {
			provider: 'v8',
			include: ['src/**/*.{ts,js,svelte}'],
			exclude: [
				'src/**/*.test.ts', // Vitest specifications
				'src/**/*.d.ts', // types only
				'src/lib/test-support/**', // fixtures and component harnesses
				'src/lib/data/{offline-test-helpers,test-helpers}.ts' // data fixtures
			],
			reporter: ['text', 'json-summary'],
			thresholds: {
				statements: 87.1,
				branches: 83.3,
				functions: 86.8,
				lines: 89.3,
				'src/lib/server/**': { statements: 96.8, branches: 95.7, functions: 97.6, lines: 97.9 }
			}
		}
	}
}));
