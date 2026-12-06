# Handbollsmatte

Ett litet mattespel för barn. Räkna rätt på talet, få bollen och svep den i mål förbi målvakten innan matchklockan tar slut.

**Spela:** https://handboll.gadde.nu/

## Funktioner

- Välj räknesätt (+ − × ÷), nivå (Lätt, Medel, Svår) och matchlängd (1–3 min)
- Flicka bollen mot målet; mål nära stolparna ger extrapoäng ("Kryssen!")
- Bonus ×2 / ×3 för svit av rätta svar
- Felsvar visar rätt svar med prickrutnät (× ÷) eller uppdelningstips (+ −), och talet kommer tillbaka snart igen
- Målvakten skrattar, firar, deppar – och retas om man funderar för länge
- Timeout-knapp (pausar även automatiskt om man byter app)
- Välj målvakt: Klassisk, Sävehof (gul-svart) eller HP Warta (vit tröja, svarta shorts)
- Topplista för alla (som på en flipperspelare): en lista per nivå och matchlängd, sparad på servern, utan inloggning
- Topplista per enhet (localStorage)
- Utmaningslänkar: skicka din poäng till någon; inställningarna låses så att det blir rättvist

## Utveckling

```bash
npm install
npm run dev      # utvecklingsserver (Vite); /api går till spelservern på :8080
npm start        # spelservern: serverar dist/ och topplistan (kör `npm run build` först)
npm run serve    # bygg + starta spelservern
npm run build    # typkontroll + dist/index.html (en enda fil)
```

React 18 + Vite + TypeScript, och en liten Node-server utan beroenden (`server/server.mjs`). Planen ritas i ett `<canvas>` (`src/Court.tsx`), frågorna skapas i `src/questions.ts`, ljuden syntetiseras med Web Audio i `src/sound.ts`.

### Publicering

Spelet paketeras som Home Assistant-appen
[Handbollsmatte i bjorngadde/home-assistant-apps](https://github.com/bjorngadde/home-assistant-apps/tree/main/handbollsmatte),
som bygger en låst commit från `main` här. När du pushar till `main` öppnar Renovate en pull request
där som flyttar till den nya commiten; merga den så erbjuder Home Assistant uppdateringen.

`npm run build:claude` bygger en variant vars utmaningslänkar pekar på spelets Claude-sida.

### Topplistan för alla

`server/server.mjs` serverar spelet och ett litet API:

- `GET /api/scores?level=medel&minutes=2` – topp 10 för den nivån och matchlängden
- `POST /api/scores` – `{name, points, goals, ops, level, minutes}`; svarar med placering och lista
- `GET /api/health`

Allt sparas i `scores.json` i `DATA_DIR` (standard `./data`), bara topp 10 per lista. Ingen
inloggning: servern kontrollerar att namn (1–12 tecken, bokstäver/siffror) och poäng är rimliga
(högst 45 poäng per mål, högst ett mål per 2 sekunder) och tar bara emot ett resultat per klient
var 15:e sekund. Vill du ta bort ett namn: redigera `scores.json` och starta om servern.

Där servern saknas (Claude-sidan, en lokalt öppnad fil) döljs topplistan för alla.

### Utmaningslänkar

Allt ligger i adressens `#`-del, ingen server behövs:

```
#utm-<räknesätt>-<nivå>-<minuter>-<poäng>-<namn i hex>
```

Räknesätt kodas `a` (+), `s` (−), `m` (×), `d` (÷); nivå `0`–`2`. Se `src/challenge.ts`.
