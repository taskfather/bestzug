# Bestzug

Schachanalyse im Browser: Screenshot hochladen, Stellung wird digital aufgestellt, Stockfish 19 nennt den besten Zug.
Statische Seite ohne Server, ohne API-Key und ohne Build-Schritt.

Lokal starten: `python3 -m http.server` im Projektordner, dann `http://localhost:8000` öffnen.

- `vision.js` findet das Brett und erkennt die Figuren mit einem kleinen neuronalen Netz (`data/figuren-netz.json`)
- `engine.js` steuert Stockfish im Web Worker
- `app.js` enthält Brett, Analyse, Spielen und Training

## Lizenzen

Das Projekt steht unter GPLv3, weil es Stockfish ausliefert (siehe `engine/COPYING.txt`).
Stockfish.js: https://github.com/nmrugg/stockfish.js. chess.js: BSD-2-Clause (`lib/chess-LICENSE.txt`).
Figuren: Colin M. L. Burnett, GPLv2+. Schriften: Alegreya und Alegreya Sans, SIL OFL.
Das Erkennungsnetz wurde mit synthetischen Bildern aus den Figurensätzen von lichess.org trainiert, von denen einige nur nicht-kommerziell nutzbar sind.
