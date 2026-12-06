# Landing page images

Since the redesign of 6 Dec 2026 the landing page shows two pictures only: the service note drawn in HTML in the hero
(`ServiceNote` in `src/app/page.tsx`) and `dashboard.jpg`. The stock photos below stay in `public/landing/` but are not
on the page any more, except `login-motor.jpg` on a store's own login page.

Photos in `public/landing/`, downloaded at 1920 px wide on 27 Nov 2026. Unsplash License and Pexels License: free for
commercial use, no attribution required. Credits kept here anyway.

| File | Slot | Source | Author | Licence | Edits |
|---|---|---|---|---|---|
| `hero.jpg` | Hero | pexels.com/photo/6925809 | Tom Tillhub | Pexels | — (replaced an abstract voxel image) |
| `workshop-wide.jpg` | Full-width photo | pexels.com/photo/18652019 | Q. Hưng Phạm | Pexels | — (first pick showed a Kawasaki sign, replaced) |
| `login-motor.jpg` | Right panel of a store's own login page (`StorePanel` in `src/components/auth/AuthShell.tsx`), 1280×1920, downloaded 29 Nov 2026 | pexels.com/photo/12741638 | Quang Nguyen Vinh | Pexels | Cropped to portrait from the 4800 px original; Honda marks on the posters cropped off and on the tool board painted over, licence plate and dealer sticker blanked (replaced a plain photo, a workbench that read as a kitchen and a car on a lift: the store is a motorbike workshop) |
| `why.jpg` | "Yang membuat Laku POS berbeda" | pexels.com/photo/40132881 | Brecht Corbeel | Pexels | — (replaced a miniature cart) |
| `step-01.jpg` | Step 01 | pexels.com/photo/4473351 | Ketut Subiyanto | Pexels | — |
| `step-02.jpg` | Step 02 | unsplash.com/photos/dIY053oqcoE | Mufid Majnun | Unsplash | — |
| `step-03.jpg` | Step 03 | pexels.com/photo/5410100 | Amina Filkins | Pexels | — |
| `statement-wide.jpg` | Wide statement image | pexels.com/photo/4090524 | Robert Jeffrey Bonto | Pexels | — (replaced cubes on a conveyor) |
| `tablet.jpg` | Navy band device shot | pexels.com/photo/25809272 | Matheus Bertelli | Pexels | — |
| `card-kasir.jpg` | Platform card: kasir | pexels.com/photo/12935064 | iMin Technology | Pexels | — |
| `card-nota.jpg` | Platform card: nota servis | pexels.com/photo/12741644 | Quang Nguyen Vinh | Pexels | — |
| `card-gudang.jpg` | Platform card: gudang | pexels.com/photo/33164257 | Th2city Santana | Pexels | — |
| `dashboard.jpg` | Second navy band | Laku POS dashboard, try-out tenant, 27 Nov 2026 (own screenshot) | — | Ours | Cropped to the content area, sidebar rail and dev badge removed |

Replace any image by keeping the file name, or pass a new `src` to `Picture` in `src/app/page.tsx`.
