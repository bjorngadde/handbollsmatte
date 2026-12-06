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
- Topplista per enhet (localStorage)
- Utmaningslänkar: skicka din poäng till någon; inställningarna låses så att det blir rättvist

## Utveckling

```bash
npm install
npm run dev      # utvecklingsserver
npm run build    # bygger dist/index.html (en enda fil)
```

React 18 + Vite + TypeScript. Planen ritas i ett `<canvas>` (`src/Court.tsx`), frågorna skapas i `src/questions.ts`, ljuden syntetiseras med Web Audio i `src/sound.ts`.

### Publicering

Spelet paketeras som Home Assistant-appen
[Handbollsmatte i bjorngadde/home-assistant-apps](https://github.com/bjorngadde/home-assistant-apps/tree/main/handbollsmatte),
som bygger en låst commit från `main` här. För att släppa en ny version: pusha till `main`, sätt
sedan `HANDBOLLSMATTE_REF` i appens `Dockerfile` till den nya commiten, höj appens version och
merga, så erbjuder Home Assistant uppdateringen.

`npm run build:claude` bygger en variant vars utmaningslänkar pekar på spelets Claude-sida.

### Utmaningslänkar

Allt ligger i adressens `#`-del, ingen server behövs:

```
#utm-<räknesätt>-<nivå>-<minuter>-<poäng>-<namn i hex>
```

Räknesätt kodas `a` (+), `s` (−), `m` (×), `d` (÷); nivå `0`–`2`. Se `src/challenge.ts`.
