# Label font licenses

All fonts in this catalog are self-hosted in this folder. The app does not load fonts from a remote server. Each family is distributed under the SIL Open Font License 1.1; the full license text is in `licenses/<id>.txt`. The Google Fonts source page is listed in `public/js/fonts.js`.

| Family | Designer / source | License | Local files | License notice |
| --- | --- | --- | --- | --- |
| DM Sans | Colophon Foundry | SIL OFL 1.1 | `dm-sans-400.woff2` | `licenses/dm-sans.txt` |
| Karla | Jonny Pinhorn | SIL OFL 1.1 | `karla-400.woff2` | `licenses/karla.txt` |
| Work Sans | Wei Huang | SIL OFL 1.1 | `work-sans-400.woff2` | `licenses/work-sans.txt` |
| Source Sans 3 | Adobe | SIL OFL 1.1 | `source-sans-3-400.woff2` | `licenses/source-sans-3.txt` |
| Manrope | Mikhail Sharanda | SIL OFL 1.1 | `manrope-400.woff2` | `licenses/manrope.txt` |
| Sora | Jonathan Barnbrook | SIL OFL 1.1 | `sora-400.woff2` | `licenses/sora.txt` |
| Outfit | Rodrigo Fuenzalida | SIL OFL 1.1 | `outfit-400.woff2` | `licenses/outfit.txt` |
| Space Grotesk | Florian Karsten | SIL OFL 1.1 | `space-grotesk-400.woff2` | `licenses/space-grotesk.txt` |
| Libre Franklin | Impallari Type | SIL OFL 1.1 | `libre-franklin-400.woff2` | `licenses/libre-franklin.txt` |
| Newsreader | Production Type | SIL OFL 1.1 | `newsreader-400.woff2` | `licenses/newsreader.txt` |
| Fraunces | Undercase Type | SIL OFL 1.1 | `fraunces-400.woff2` | `licenses/fraunces.txt` |
| Instrument Sans | Instrument | SIL OFL 1.1 | `instrument-sans-400.woff2` | `licenses/instrument-sans.txt` |
| Archivo | Omnibus-Type | SIL OFL 1.1 | `archivo-400.woff2` | `licenses/archivo.txt` |
| Nunito Sans | Vernon Adams | SIL OFL 1.1 | `nunito-sans-400.woff2` | `licenses/nunito-sans.txt` |
| Quicksand | Andrew Paglinawan | SIL OFL 1.1 | `quicksand-400.woff2` | `licenses/quicksand.txt` |
| Varela Round | Joe Prince | SIL OFL 1.1 | `varela-round-400.woff2` | `licenses/varela-round.txt` |
| DM Mono | Colophon Foundry | SIL OFL 1.1 | `dm-mono-400.woff2`, `dm-mono-500.woff2` | `licenses/dm-mono.txt` |
| IBM Plex Mono | IBM | SIL OFL 1.1 | `ibm-plex-mono-400.woff2`, `ibm-plex-mono-500.woff2` | `licenses/ibm-plex-mono.txt` |
| Space Mono | Colophon Foundry | SIL OFL 1.1 | `space-mono-400.woff2` | `licenses/space-mono.txt` |
| JetBrains Mono | JetBrains | SIL OFL 1.1 | `jetbrains-mono-400.woff2` | `licenses/jetbrains-mono.txt` |

## Notes

- DM Mono 400/500 already existed in this folder and is reused; it is not duplicated in `fonts.css`.
- Varela Round has only a 400 weight. The app uses it at 400 for labels.
- The 500 face shares the 400 file for families whose 500 file was byte-identical (DM Sans, Karla, Work Sans, Source Sans 3, Manrope, Sora, Outfit, Space Grotesk, Libre Franklin, Newsreader, Fraunces, Instrument Sans, Archivo, Nunito Sans, Quicksand, Space Mono, JetBrains Mono). The duplicate 500 copies were removed to keep the bundle small; CSS still declares both weights.
- The catalog is intentionally limited to Latin subsets to keep the app small and fully offline.
