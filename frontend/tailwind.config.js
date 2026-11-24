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
  			// Minuet brand, same values as minuet.studiko.app
  			paper: '#F6F3EC',
  			ink: '#1E2A21',
  			moss: '#3D5A3A',
  			honey: { DEFAULT: '#F3C969', soft: '#FBEFCB' },
  			sage: '#E8EEDD',
  			// Warm neutrals tinted from paper and ink. Overrides Tailwind gray so every screen sits in the brand.
  			gray: {
  				50: '#FAF8F3',
  				100: '#F2EEE5',
  				200: '#E4DFD3',
  				300: '#D3CDBF',
  				400: '#A3A597',
  				500: '#6B7062',
  				600: '#5A6054',
  				700: '#464C41',
  				800: '#2F362F',
  				900: '#1E2A21',
  				950: '#131A15'
  			},
  			neutral: {
  				50: '#FAF8F3',
  				100: '#F2EEE5',
  				200: '#E4DFD3',
  				300: '#D3CDBF',
  				400: '#A3A597',
  				500: '#6B7062',
  				600: '#5A6054',
  				700: '#464C41',
  				800: '#2F362F',
  				900: '#1E2A21',
  				950: '#131A15'
  			},
  			// Minuet moss: the app's accent scale. Overrides Tailwind indigo, which the UI uses for accents.
  			indigo: {
  				50: '#F1F5EE',
  				100: '#E1EAD9',
  				200: '#C6D6B8',
  				300: '#A3BD8F',
  				400: '#7E9F6A',
  				500: '#5F8250',
  				600: '#3D5A3A',
  				700: '#324A30',
  				800: '#283C27',
  				900: '#1E2D1E',
  				950: '#141E14'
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