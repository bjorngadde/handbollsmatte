# Målvaktsfigurer (Blender + MPFB)

Målvakterna byggs i Blender med MPFB (MakeHuman för Blender) och exporteras som GLB till `src/assets/keeper/`.
Allt styrs av skript och en förinställning per figur, så en figur byggs om från grunden med ett kommando.

## Förutsättningar

- Blender (5.3) med tillägget **MPFB** (Get Extensions) och MPFB:s systemtillgångar installerade
  (*MPFB-fliken → Start here → Install pack from zip*).
- Tillägget **MCP for Blender** aktiverat och dess server startad (sidopanelen `N` → *MCP for Blender* →
  *Start MCP Server*). Det lyssnar på `localhost:9876` och kör Python som skickas dit. Låt det bara lyssna på
  localhost.
- WSL med speglat nätverk (`networkingMode=mirrored`) så att `localhost` når Blender på Windows.

## Bygga en figur

`tools/keeper/make.sh anna` gör allt nedan i ett svep. Stegen var för sig:

```bash
python3 tools/keeper/bl.py tools/keeper/build.py anna      # bygger figuren i Blender (raderar scenen först!)
python3 tools/keeper/bl.py tools/keeper/preview.py PREVIEW_DIR='C:\temp' VIEWS=front,threeq,back,face
python3 tools/keeper/bl.py tools/keeper/export.py anna     # -> tools/keeper/out/anna.raw.glb
npx @gltf-transform/cli@4 sparse tools/keeper/out/anna.raw.glb tools/keeper/out/anna.sparse.glb
npx @gltf-transform/cli@4 optimize tools/keeper/out/anna.sparse.glb src/assets/keeper/anna.glb \
  --compress meshopt --texture-compress webp --simplify false --join false --instance false --palette false --flatten false --prune-attributes false
```

`build.py` gör:

1. MPFB-människa från förinställningen i `characters.json` (kön, ålder, muskler, längd …), skelettet
   `game_engine` (53 ben) först, sedan hud, ögon, bryn, fransar, hår, tänder, tunga och skor (som då får vikter).
2. Kroppsformen bakas in och 13 ansiktsuttryck läggs till som shape keys från MPFB:s uttrycksenheter
   (blinkningar, ögonbryn, leende, öppen mun, sur mun …), överförda till bryn, fransar, tänder och tunga.
3. Matchdräkten (`garments.py`): tröja, shorts och strumpor skärs ut ur kroppen med plana snitt och görs om till
   riktiga plagg:
   - Snittet vidgas till en slät tub med rörelsevidd, så att tyget hänger från axlar, byst och höfter i stället för att
     följa kroppen som en hinna. Sedan faller det med tygsimulering över en konvex "provdocka", först grovt, sedan fint.
   - Vecken bakas till en normalkarta och en skuggkarta per plagg (`kit_*_normal`, `kit_*_folds`). Fållarna viks in.
   - Tröjans nederkant tar över shortsens vikter, så att den följer med när ett lår lyfts.
   - Vertexfärgen `kitmask` innehåller **avstånd**, inte färger: R = till ärmsömmen (0,5 = på sömmen, mer = ärm),
     G = till närmaste fåll, B = hur djupt i armhålan. Skalan `MASK_RANGE` (6 cm) måste stämma med `kit.ts`, som lägger
     på lagfärger, kantband, sömmar och själva väven. Numret har en egen UV-karta.
   - Huden under dräkten tas bort. Bygget **avbryts med ett fel** om hud syns genom ett plagg eller om något som måste
     vara täckt finns kvar.
4. Fjäderben (`spring_*`) för hästsvans, tröjans nederkant, ärmöppningar och shorts. Spelet simulerar dem i `springs.ts`.

`export.py` byter MPFB:s Blender-material mot enkla PBR-material, ger delarna fasta namn (`body`, `jersey`,
`hair` …), krymper texturerna och skriver GLB med skelett och uttryck. `gltf-transform` komprimerar
(meshopt + WebP + glesa morph targets): runt 1,0–1,2 MB.

## Ny figur

Lägg till en post i `characters.json` (t.ex. en man: `"gender": 1.0`, annat hår, `"skin": "young_african_male"`)
och kör stegen ovan med det namnet. Tillgängliga hudar, frisyrer, bryn och skor finns i MPFB:s datamapp
(`%APPDATA%\Blender Foundation\Blender\5.3\extensions\.user\blender_org\mpfb\data`).
