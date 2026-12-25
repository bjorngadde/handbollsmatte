# Handbollsmatte

Ett litet mattespel för barn. Räkna rätt på talet, få bollen och svep den i mål förbi målvakten innan matchklockan tar slut.

**Spela:** https://handboll.gadde.nu/

## Funktioner

- Välj räknesätt (+ − × ÷), nivå (Lätt, Medel, Svår) och matchlängd (1–3 min)
- Flicka bollen mot målet; mål nära stolparna ger extrapoäng ("Krysset!")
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
npm run build    # typkontroll + dist/index.html (en fil) och 3D-modellerna (dist/*.glb) bredvid
```

React 18 + Vite + TypeScript, och en liten Node-server utan beroenden (`server/server.mjs`). Frågorna skapas i `src/questions.ts`, ljuden syntetiseras med Web Audio i `src/sound.ts`.

### 3D-planen

Planen är 3D (three.js via React Three Fiber) i `src/three/`. `src/three/Court3D.tsx` tar samma props som den gamla
2D-planen (`src/Court.tsx`), som finns kvar: `?2d` i adressen, eller en enhet utan WebGL2, ger 2D. Allt är
genererat i kod, utom figurerna och publiken som är GLB-filer från Blender. Sidan är en HTML-fil och modellerna
ligger som egna filer bredvid (`dist/*.glb`, med hash i namnet så att servern kan cacha dem länge). Den som
publicerar `dist/` någon annanstans måste ta med `.glb`-filerna.

- `Court3D.tsx` spelloopen, med delarna i `game/` (svep, tillstånd, humör, resultat, text); `director.ts` kameran (TV-vinklar, slowmo, klipp)
- Tredjepersonsvy som standard: skytten Maja (`shooter/`) laddar upp medan man sveper och kastar; `?view=fp` ger förstapersonsvyn
- `character/` delad figurmotor (GLB, skelett, ansikte, ögon, hår, dräkt) för målvakten Anna och skytten Maja; figurerna byggs i Blender (`tools/keeper`), publiken i `tools/crowd`
- `physics.ts` bollens flykt (luftmotstånd, skruv, studs), stolpar, nät och domaren (`ShotJudge`); `flick.ts` svep → skott
- `keeper/` målvakten: skelett, utseende, ansikte, räddningar (`plan.ts` har svårighetsgraderna), humör. Hon läser
  skottet: siktar man länge (från ca 1 s) blir hon snabbare och träffsäkrare och kliver in i skottlinjen, och säger
  till. Hon fångar bollen när båda händerna kommer runt den (`keeper/grip.ts`), annars styr hon den; en fångad boll drar hon in
  till bröstet med båda händerna. Greppen formas av `character/handgrip.ts`, och Majas boll placeras efter hennes riktiga hand.
  Räddningsprocent mäts i målvaktslabbet med riktiga ben och kolliderare: `window.__lab.sweep('medel', 200)` på
  `/lab.html?scene=keeper` (`keeper/reach.test.ts` är en snabbare grovtest av den procedurella målvakten, `AIM=1.5`
  simulerar sikttid)
- `Goal.tsx` + `net.ts` målet och nätet (tygsimulering), `Ball.tsx` bollen, `arena/` + `Arena.tsx` hallen och publiken
- `Stage.tsx` ljus, `Effects.tsx` efterbehandling, `quality.ts` kvalitetsnivåer (`?q=low|medium|high`, sänks automatiskt om det går trögt)

`npm run dev` och öppna `/lab.html?scene=game|keeper|goal|arena` för sandlådor (inte med i bygget).
Fysiktesterna: `node --test src/three/physics.test.ts src/three/flick.test.ts`.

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
