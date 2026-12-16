/** @type {import('tailwindcss').Config} */
module.exports = {
    darkMode: ['class'],
    content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
  	extend: {
  		// Short windows: quarter snaps (about 408-516px tall) and Mac quarter tiles.
  		screens: { short: { raw: '(max-height: 560px)' } },
  		fontFamily: {
  			sans: ['var(--font-plex-sans)', 'system-ui', 'sans-serif'],
  			display: ['var(--font-bricolage)', 'var(--font-plex-sans)', 'sans-serif'],
  			mono: ['var(--font-plex-mono)', 'ui-monospace', 'monospace']
  		},
  		colors: {
  			background: 'hsl(var(--background))',
  			foreground: 'hsl(var(--foreground))',
  			border: 'hsl(var(--border))',
  			input: 'hsl(var(--input))',
  			ring: 'hsl(var(--ring))',
  			primary: {
  				DEFAULT: 'hsl(var(--primary))',
  				foreground: 'hsl(var(--primary-foreground))'
  			},
  			secondary: {
  				DEFAULT: 'hsl(var(--secondary))',
  				foreground: 'hsl(var(--secondary-foreground))'
  			},
  			tertiary: '#6B7062',
  			// Minuet brand, same values as minuet.studiko.app. Every color is a CSS variable (globals.css) so dark
  			// mode can flip the palette: deep forest green surfaces, paper-colored text, light moss accents.
  			white: 'rgb(var(--c-white) / <alpha-value>)',
  			paper: 'rgb(var(--c-paper) / <alpha-value>)',
  			ink: 'rgb(var(--c-ink) / <alpha-value>)',
  			moss: 'rgb(var(--c-moss) / <alpha-value>)',
  			honey: { DEFAULT: '#F3C969', soft: 'rgb(var(--c-honey-soft) / <alpha-value>)' },
  			sage: 'rgb(var(--c-sage) / <alpha-value>)',
  			// Fixed dark green for surfaces that stay dark in both themes (the recording pill, tooltips).
  			night: '#1E2A21',
  			// Warm neutrals tinted from paper and ink. Overrides Tailwind gray so every screen sits in the brand.
  			gray: {
  				50: 'rgb(var(--c-gray-50) / <alpha-value>)',
  				100: 'rgb(var(--c-gray-100) / <alpha-value>)',
  				200: 'rgb(var(--c-gray-200) / <alpha-value>)',
  				300: 'rgb(var(--c-gray-300) / <alpha-value>)',
  				400: 'rgb(var(--c-gray-400) / <alpha-value>)',
  				500: 'rgb(var(--c-gray-500) / <alpha-value>)',
  				600: 'rgb(var(--c-gray-600) / <alpha-value>)',
  				700: 'rgb(var(--c-gray-700) / <alpha-value>)',
  				800: 'rgb(var(--c-gray-800) / <alpha-value>)',
  				900: 'rgb(var(--c-gray-900) / <alpha-value>)',
  				950: 'rgb(var(--c-gray-950) / <alpha-value>)',
  			},
  			neutral: {
  				50: 'rgb(var(--c-gray-50) / <alpha-value>)',
  				100: 'rgb(var(--c-gray-100) / <alpha-value>)',
  				200: 'rgb(var(--c-gray-200) / <alpha-value>)',
  				300: 'rgb(var(--c-gray-300) / <alpha-value>)',
  				400: 'rgb(var(--c-gray-400) / <alpha-value>)',
  				500: 'rgb(var(--c-gray-500) / <alpha-value>)',
  				600: 'rgb(var(--c-gray-600) / <alpha-value>)',
  				700: 'rgb(var(--c-gray-700) / <alpha-value>)',
  				800: 'rgb(var(--c-gray-800) / <alpha-value>)',
  				900: 'rgb(var(--c-gray-900) / <alpha-value>)',
  				950: 'rgb(var(--c-gray-950) / <alpha-value>)',
  			},
  			// Minuet moss: the app's accent scale. Overrides Tailwind indigo, which the UI uses for accents.
  			indigo: {
  				50: 'rgb(var(--c-indigo-50) / <alpha-value>)',
  				100: 'rgb(var(--c-indigo-100) / <alpha-value>)',
  				200: 'rgb(var(--c-indigo-200) / <alpha-value>)',
  				300: 'rgb(var(--c-indigo-300) / <alpha-value>)',
  				400: 'rgb(var(--c-indigo-400) / <alpha-value>)',
  				500: 'rgb(var(--c-indigo-500) / <alpha-value>)',
  				600: 'rgb(var(--c-indigo-600) / <alpha-value>)',
  				700: 'rgb(var(--c-indigo-700) / <alpha-value>)',
  				800: 'rgb(var(--c-indigo-800) / <alpha-value>)',
  				900: 'rgb(var(--c-indigo-900) / <alpha-value>)',
  				950: 'rgb(var(--c-indigo-950) / <alpha-value>)',
  			},
  			card: {
  				DEFAULT: 'hsl(var(--card))',
  				foreground: 'hsl(var(--card-foreground))'
  			},
  			popover: {
  				DEFAULT: 'hsl(var(--popover))',
  				foreground: 'hsl(var(--popover-foreground))'
  			},
  			muted: {
  				DEFAULT: 'hsl(var(--muted))',
  				foreground: 'hsl(var(--muted-foreground))'
  			},
  			accent: {
  				DEFAULT: 'hsl(var(--accent))',
  				foreground: 'hsl(var(--accent-foreground))'
  			},
  			destructive: {
  				DEFAULT: 'hsl(var(--destructive))',
  				foreground: 'hsl(var(--destructive-foreground))'
  			},
  			chart: {
  				'1': 'hsl(var(--chart-1))',
  				'2': 'hsl(var(--chart-2))',
  				'3': 'hsl(var(--chart-3))',
  				'4': 'hsl(var(--chart-4))',
  				'5': 'hsl(var(--chart-5))'
  			}
  		},
  		borderRadius: {
  			lg: 'var(--radius)',
  			md: 'calc(var(--radius) - 2px)',
  			sm: 'calc(var(--radius) - 4px)'
  		},
  		keyframes: {
  			'accordion-down': {
  				from: {
  					height: '0'
  				},
  				to: {
  					height: 'var(--radix-accordion-content-height)'
  				}
  			},
  			'accordion-up': {
  				from: {
  					height: 'var(--radix-accordion-content-height)'
  				},
  				to: {
  					height: '0'
  				}
  			}
  		},
  		animation: {
  			'accordion-down': 'accordion-down 0.2s ease-out',
  			'accordion-up': 'accordion-up 0.2s ease-out'
  		}
  	}
  },
  plugins: [
    require("tailwindcss-animate"),
    require("@tailwindcss/typography"),
    require("@tailwindcss/container-queries"),
  ],
}