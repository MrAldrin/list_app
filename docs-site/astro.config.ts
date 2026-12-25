import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';
import { BASE, GROUPS, HOME, slug } from './pages';

export default defineConfig({
	base: BASE,
	devToolbar: { enabled: false },
	integrations: [
		starlight({
			title: 'ListR',
			description: 'Documentation for ListR, a shared list app.',
			customCss: ['./src/theme.css'],
			social: [
				{
					icon: 'github',
					label: 'GitHub',
					href: 'https://github.com/MrAldrin/list_app'
				}
			],
			sidebar: [
				{ label: 'Start', slug: slug(HOME) },
				...GROUPS.map(({ label, pages }) => ({
					label,
					items: pages.map((page) => ({
						label: page.label,
						slug: slug(page.source)
					}))
				}))
			]
		})
	]
});
